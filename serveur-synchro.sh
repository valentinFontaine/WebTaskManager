#!/data/data/com.termux/files/usr/bin/bash
# serveur-synchro.sh -- serveur de synchronisation taskchampion sur le telephone (Termux).
#
# Usage :
#   ./serveur-synchro.sh start              # lance le superviseur en arriere-plan (+ wake-lock)
#   ./serveur-synchro.sh stop               # arret propre (serveur + superviseur)
#   ./serveur-synchro.sh status             # en marche ou non, dernier signe de vie, instantanes
#   ./serveur-synchro.sh instantane         # prend un instantane tout de suite
#   ./serveur-synchro.sh restaurer FICHIER  # remplace la base du serveur (serveur arrete)
#   ./serveur-synchro.sh run                # superviseur au premier plan (appele par start)
#
# Le superviseur :
#   - relance le serveur s'il meurt, et le note dans le journal ;
#   - prend toutes les TCSS_INTERVALLE secondes un instantane COHERENT de la base
#     (API de sauvegarde SQLite, via le module sqlite3 de python : aucun paquet a
#     installer), seulement si la base a change, dans un dossier que Syncthing envoie
#     aux PC en « Send Only ». Ne jamais faire synchroniser la base vivante elle-meme :
#     copiee pendant une ecriture, elle peut etre incoherente ;
#   - tient un fichier « vivant » (horodatage a chaque tour) : si Android tue tout
#     Termux, le prochain demarrage note un arret non propre et le dernier signe de vie.
#     C'est la mesure de l'inconnue 4 (survie a une journee d'Android).
#
# Restauration : un pair qui a synchronise APRES l'instantane restaure doit etre repris
# (`wtm reprise` sur le PC : export -> base neuve -> sync -> import -> sync). Par HTTP,
# `task sync` echoue en « 410 Gone », avec ou sans modification locale (mesure reelle du
# 2026-12-21). Avec un serveur local en fichier (tests seulement), un pair sans modification
# locale synchronise sans erreur et diverge en silence. Reprendre chaque pair concerne
# sans attendre l'erreur. D'ou l'interet d'instantanes frequents.

set -euo pipefail

TCSS_BIN="${TCSS_BIN:-$HOME/.cargo/bin/taskchampion-sync-server}"
TCSS_PORT="${TCSS_PORT:-10222}"
TCSS_DATA="${TCSS_DATA:-$HOME/taskchampion-serveur}"
TCSS_SAUVEGARDE="${TCSS_SAUVEGARDE:-$HOME/storage/shared/Documents/Tel-vers-pc/taskchampion}"  # partage Syncthing Send Only
TCSS_INTERVALLE="${TCSS_INTERVALLE:-900}"     # secondes entre deux instantanes
TCSS_GARDER_JOURS="${TCSS_GARDER_JOURS:-14}"  # instantanes quotidiens conserves
TCSS_RELANCE_S="${TCSS_RELANCE_S:-10}"        # attente avant de relancer un serveur mort
# Le wake-lock est global a Termux : un serveur d'essai (TCSS_WAKELOCK=0) ne doit ni le
# poser ni, surtout, le lever a son arret, ce qui exposerait le vrai serveur a Android.
TCSS_WAKELOCK="${TCSS_WAKELOCK:-1}"

BASE="$TCSS_DATA/taskchampion-sync-server.sqlite3"
ETAT="$TCSS_DATA/.superviseur"                # hors de la base, a cote d'elle
JOURNAL="$ETAT/journal.log"
PIDFILE="$ETAT/superviseur.pid"
VIVANT="$ETAT/vivant"
ARRET_PROPRE="$ETAT/arret-propre"

maintenant() { date '+%Y-%m-%d %H:%M:%S'; }
journal() { mkdir -p "$ETAT"; echo "$(maintenant) $*" >> "$JOURNAL"; }
die() { echo "ERREUR : $*" >&2; exit 1; }

superviseur_pid() {
    [ -f "$PIDFILE" ] || return 1
    local pid; pid="$(cat "$PIDFILE")"
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && echo "$pid"
}

# Instantane coherent de la base, ecrit de facon atomique (tmp + rename) pour que
# Syncthing ne voie jamais un fichier a moitie ecrit. Ignore si rien n'a change.
instantane() {
    [ -f "$BASE" ] || { journal "instantane : pas encore de base ($BASE)"; return 0; }
    mkdir -p "$TCSS_SAUVEGARDE"
    local tmp="$TCSS_SAUVEGARDE/.serveur-en-cours.sqlite3"
    local dernier="$TCSS_SAUVEGARDE/serveur-dernier.sqlite3"
    local jour; jour="$TCSS_SAUVEGARDE/serveur-$(date +%Y-%m-%d).sqlite3"
    rm -f "$tmp"
    python - "$BASE" "$tmp" <<'EOF'
import sqlite3, sys
src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.execute("PRAGMA journal_mode=DELETE")  # fichier autonome, sans -wal a cote
dst.close(); src.close()
EOF
    if [ -f "$dernier" ] && cmp -s "$tmp" "$dernier"; then
        rm -f "$tmp"
        return 0
    fi
    cp "$tmp" "$jour.tmp" && mv -f "$jour.tmp" "$jour"
    mv -f "$tmp" "$dernier"
    journal "instantane pris ($(wc -c < "$dernier") octets)"
    find "$TCSS_SAUVEGARDE" -maxdepth 1 -name 'serveur-20*.sqlite3' -mtime +"$TCSS_GARDER_JOURS" -print -delete \
        | while read -r f; do journal "instantane perime supprime : $(basename "$f")"; done
}

run() {
    mkdir -p "$TCSS_DATA" "$ETAT"
    [ -x "$TCSS_BIN" ] || die "binaire introuvable : $TCSS_BIN"
    if [ -f "$VIVANT" ] && [ ! -f "$ARRET_PROPRE" ]; then
        journal "ARRET NON PROPRE du precedent superviseur ; dernier signe de vie : $(cat "$VIVANT")"
    fi
    rm -f "$ARRET_PROPRE"
    echo $$ > "$PIDFILE"
    journal "superviseur demarre (pid $$, port $TCSS_PORT, uptime $(cut -d' ' -f1 /proc/uptime 2>/dev/null || echo '?')s)"

    local srv=""
    arreter() {
        journal "arret demande"
        if [ -n "$srv" ] && kill -0 "$srv" 2>/dev/null; then
            kill "$srv" 2>/dev/null || true
            wait "$srv" 2>/dev/null || true
        fi
        instantane || journal "instantane final en echec"
        touch "$ARRET_PROPRE"
        rm -f "$PIDFILE"
        journal "superviseur arrete proprement"
        exit 0
    }
    trap arreter TERM INT HUP

    while true; do
        "$TCSS_BIN" -l "localhost:$TCSS_PORT" -d "$TCSS_DATA" >> "$ETAT/serveur.log" 2>&1 &
        srv=$!
        journal "serveur demarre (pid $srv)"
        while kill -0 "$srv" 2>/dev/null; do
            maintenant > "$VIVANT"
            # sleep en arriere-plan + wait : le trap reagit sans attendre la fin du sleep
            sleep "$TCSS_INTERVALLE" & wait $! || true
            kill -0 "$srv" 2>/dev/null || break
            instantane || journal "instantane en echec"
        done
        local rc=0; wait "$srv" 2>/dev/null || rc=$?
        journal "SERVEUR MORT (code $rc) ; relance dans ${TCSS_RELANCE_S}s"
        srv=""
        sleep "$TCSS_RELANCE_S" & wait $! || true
    done
}

start() {
    local pid
    if pid="$(superviseur_pid)"; then echo "Deja en marche (superviseur pid $pid)."; return 0; fi
    [ "$TCSS_WAKELOCK" = 1 ] && command -v termux-wake-lock >/dev/null && termux-wake-lock || true
    mkdir -p "$TCSS_DATA" "$ETAT"
    setsid nohup "$0" run >> "$ETAT/superviseur.log" 2>&1 < /dev/null &
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        sleep 0.5
        if pid="$(superviseur_pid)"; then echo "Superviseur lance (pid $pid), serveur sur localhost:$TCSS_PORT."; return 0; fi
    done
    die "le superviseur ne s'est pas lance ; voir $ETAT/superviseur.log et $JOURNAL"
}

stop() {
    local pid
    if ! pid="$(superviseur_pid)"; then echo "Pas de superviseur en marche."; return 0; fi
    kill "$pid"
    for _ in $(seq 1 40); do
        kill -0 "$pid" 2>/dev/null || { echo "Arrete."; [ "$TCSS_WAKELOCK" = 1 ] && command -v termux-wake-unlock >/dev/null && termux-wake-unlock || true; return 0; }
        sleep 0.5
    done
    die "le superviseur (pid $pid) ne s'arrete pas"
}

status() {
    local pid
    if pid="$(superviseur_pid)"; then echo "En marche : superviseur pid $pid, port $TCSS_PORT."; else echo "Arrete."; fi
    [ -f "$VIVANT" ] && echo "Dernier signe de vie : $(cat "$VIVANT")"
    [ -f "$TCSS_SAUVEGARDE/serveur-dernier.sqlite3" ] && \
        echo "Dernier instantane : $(date -r "$TCSS_SAUVEGARDE/serveur-dernier.sqlite3" '+%Y-%m-%d %H:%M:%S')"
    [ -f "$JOURNAL" ] && { echo "--- journal (10 dernieres lignes)"; tail -n 10 "$JOURNAL"; }
    return 0
}

restaurer() {
    local src="${1:-}"
    [ -f "$src" ] || die "usage : $0 restaurer FICHIER (fichier introuvable : '$src')"
    superviseur_pid >/dev/null && die "le serveur tourne : '$0 stop' d'abord"
    mkdir -p "$TCSS_DATA"
    if [ -f "$BASE" ]; then
        local garde; garde="$BASE.avant-restauration-$(date +%Y%m%d-%H%M%S)"
        mv "$BASE" "$garde"
        echo "Ancienne base gardee : $garde"
    fi
    rm -f "$BASE-wal" "$BASE-shm"
    cp "$src" "$BASE"
    journal "base restauree depuis $src"
    echo "Base restauree. Tout pair ayant synchronise apres cet instantane doit etre repris (wtm reprise),"
    echo "(par HTTP, il echoue en 410 Gone ; le reprendre meme s'il ne signale rien)."
}

case "${1:-}" in
    start) start ;;
    stop) stop ;;
    status) status ;;
    instantane) instantane; echo "Fait." ;;
    restaurer) restaurer "${2:-}" ;;
    run) run ;;
    *) sed -n '2,10p' "$0"; exit 2 ;;
esac
