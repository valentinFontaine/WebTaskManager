#!/data/data/com.termux/files/usr/bin/bash
# essai-serveur-synchro.sh -- essai de bout en bout de serveur-synchro.sh, sur le telephone.
#
# Tout se passe dans un repertoire temporaire, sur un port jetable (10223) : aucune
# base reelle n'est touchee. Usage : ./tools/essai-serveur-synchro.sh [chemin/serveur-synchro.sh]
#
# Verifie : lancement, synchro entre deux bases, instantane pris puis saute si rien
# n'a change, relance d'un serveur tue (et sa trace au journal), arret propre,
# detection d'un arret non propre (kill -9 de tout, comme Android), restauration
# d'un instantane dans un serveur neuf et synchro d'une base vierge depuis lui.

set -uo pipefail

SCRIPT="${1:-$(cd "$(dirname "$0")/.." && pwd)/serveur-synchro.sh}"
[ -f "$SCRIPT" ] || { echo "introuvable : $SCRIPT" >&2; exit 2; }

ESSAI="$(mktemp -d "${TMPDIR:-/tmp}/essai-tcss.XXXXXX")"
export TCSS_PORT=10223
export TCSS_DATA="$ESSAI/serveur"
export TCSS_SAUVEGARDE="$ESSAI/sauvegarde"
export TCSS_INTERVALLE=2
export TCSS_RELANCE_S=1
export TCSS_WAKELOCK=0   # ne jamais lever le wake-lock du vrai serveur
JOURNAL="$TCSS_DATA/.superviseur/journal.log"
CLIENT_ID="$(python -c 'import uuid; print(uuid.uuid4())')"
SECRET="essai-$(date +%s)"

ok=0; ko=0
verifie() {  # verifie "libelle" commande...
    local lib="$1"; shift
    if "$@"; then echo "  OK  $lib"; ok=$((ok+1)); else echo "  KO  $lib"; ko=$((ko+1)); fi
}
nettoyer() {
    TCSS_DATA="$ESSAI/serveur" bash "$SCRIPT" stop >/dev/null 2>&1
    TCSS_DATA="$ESSAI/serveur2" bash "$SCRIPT" stop >/dev/null 2>&1
    pkill -f "[t]askchampion-sync-server -l localhost:$TCSS_PORT" 2>/dev/null
    rm -rf "$ESSAI"
}
trap nettoyer EXIT

base() {  # base NOM : cree un taskrc jetable qui pointe le serveur d'essai
    mkdir -p "$ESSAI/$1"
    cat > "$ESSAI/$1/taskrc" <<EOF
data.location=$ESSAI/$1/data
confirmation=off
verbose=nothing
sync.server.url=http://localhost:$TCSS_PORT
sync.server.client_id=$CLIENT_ID
sync.encryption_secret=$SECRET
EOF
}
tw() { local b="$1"; shift; TASKRC="$ESSAI/$b/taskrc" TASKDATA="$ESSAI/$b/data" task "$@"; }
nb() { tw "$1" status:pending count 2>/dev/null; }
nb_lignes() { grep -c "$1" "$JOURNAL" 2>/dev/null || true; }
attendre() {  # attendre SECONDES commande... : vrai des que la commande l'est
    local fin=$((SECONDS + $1)); shift
    until "$@"; do [ "$SECONDS" -ge "$fin" ] && return 1; sleep 0.5; done
}
# [t] : le motif ne se reconnait pas lui-meme dans la ligne de commande de pgrep/bash -c
MOTIF_SRV="[t]askchampion-sync-server -l localhost:$TCSS_PORT"
serveur_absent() { ! pgrep -f "$MOTIF_SRV" >/dev/null; }
deux_demarrages() { [ "$(nb_lignes 'serveur demarre')" -ge 2 ]; }

echo "Essai dans $ESSAI (port $TCSS_PORT)"
base A; base B; base C

echo "1. Lancement et synchro entre deux bases"
bash "$SCRIPT" start
verifie "superviseur en marche" bash -c "bash '$SCRIPT' status | grep -q 'En marche'"
tw A add "essai un" >/dev/null; tw A add "essai deux" >/dev/null; tw A add "essai trois accentué" >/dev/null
tw A sync >/dev/null 2>&1; tw B sync >/dev/null 2>&1
verifie "B recoit les 3 taches de A" [ "$(nb B)" = 3 ]

echo "2. Instantanes"
sleep 5
verifie "instantane pris" [ -f "$TCSS_SAUVEGARDE/serveur-dernier.sqlite3" ]
verifie "instantane du jour present" [ -f "$TCSS_SAUVEGARDE/serveur-$(date +%Y-%m-%d).sqlite3" ]
verifie "instantane sans -wal a cote" [ ! -e "$TCSS_SAUVEGARDE/serveur-dernier.sqlite3-wal" ]
avant="$(nb_lignes 'instantane pris')"
sleep 5
verifie "aucun nouvel instantane sans changement ($avant)" [ "$(nb_lignes 'instantane pris')" = "$avant" ]

echo "3. Serveur tue : relance"
pkill -f "$MOTIF_SRV"
verifie "serveur redemarre (2 demarrages)" attendre 15 deux_demarrages
verifie "mort notee au journal" grep -q 'SERVEUR MORT' "$JOURNAL"
tw B add "essai quatre, apres relance" >/dev/null
verifie "synchro de B apres relance" tw B sync
tw A sync >/dev/null 2>&1
verifie "A recoit la tache de B" [ "$(nb A)" = 4 ]

echo "4. Arret propre"
bash "$SCRIPT" stop
verifie "arret propre au journal" grep -q 'superviseur arrete proprement' "$JOURNAL"
verifie "plus de serveur sur le port" serveur_absent

echo "5. Arret non propre (kill -9 de tout, comme Android)"
bash "$SCRIPT" start >/dev/null
sleep 1
kill -9 "$(cat "$TCSS_DATA/.superviseur/superviseur.pid")"
pkill -9 -f "$MOTIF_SRV"
sleep 1
bash "$SCRIPT" start >/dev/null
verifie "arret non propre detecte" grep -q 'ARRET NON PROPRE' "$JOURNAL"
bash "$SCRIPT" stop >/dev/null

echo "6. Restauration dans un serveur neuf, base vierge"
cp "$TCSS_SAUVEGARDE/serveur-dernier.sqlite3" "$ESSAI/copie.sqlite3"
export TCSS_DATA="$ESSAI/serveur2"
bash "$SCRIPT" restaurer "$ESSAI/copie.sqlite3" >/dev/null
bash "$SCRIPT" start >/dev/null
verifie "base vierge synchronisee depuis le serveur restaure" tw C sync
verifie "C recoit les 4 taches" [ "$(nb C)" = 4 ]
verifie "accent intact" bash -c "TASKRC='$ESSAI/C/taskrc' TASKDATA='$ESSAI/C/data' task export 2>/dev/null | grep -q 'accentué'"
verifie "refus de restaurer serveur en marche" bash -c "! bash '$SCRIPT' restaurer '$ESSAI/copie.sqlite3' 2>/dev/null"
bash "$SCRIPT" stop >/dev/null

echo
echo "Resultat : $ok OK, $ko KO"
[ "$ko" -eq 0 ]
