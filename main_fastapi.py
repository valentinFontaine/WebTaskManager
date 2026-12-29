#!/usr/bin/env python3
"""
TaskWarrior Web UI - FastAPI Backend Server
A modern FastAPI server to interface with TaskWarrior commands
"""

import asyncio
import functools
import signal
import subprocess
import sys
import json
import os
import re
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import List, Optional
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse, FileResponse, Response
from pydantic import BaseModel

import plan_runner
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tools'))
import wtm  # noqa: E402
import agendas
import console
import import_csv
import decoupage
import objectifs
import outlook
import vue_ensemble
import revue
import semaine
import urgences
from config import (
    DEVELOPER_MODE, DEBUG_FILE, TASK_TIMEOUT, KANBAN_COLUMNS,
    NOTIFICATION_TIMEOUT, CONTEXT_CACHE_TTL,
    HOTE, PORT, BASE_PROD, DOSSIER_PROD, FERMER_JALONS_AUTO,
    PLANIFICATEUR_CONFIG, PLANIFICATEUR_RACINE,
    AGENDA_AUTO, AGENDA_PERIODE,
)
from fastapi_models import (
    TaskBase, TaskCreate, TaskModify, ResponseModel, CommandResult, Portee)


# TW_WEB=1 signale aux hooks TaskWarrior qu'ils tournent dans un contexte web,
# donc sans terminal : un hook bien ecrit s'abstient alors de demander une saisie.
_TW_ENV = {**os.environ, 'TW_WEB': '1'}


# L'heritage d'urgence coute 4 s sur 5 a l'export. Les ecrans qui trient par urgence le
# recalculent (_deux_exports, urgences.py) ; les autres s'en passent.
SANS_HERITAGE = 'task rc.urgency.inherit=off'
TASK_LECTURE = f'{SANS_HERITAGE} rc.gc=off'

# Les routes tournent en parallele, chacune dans son fil. Une ecriture est souvent une
# sequence (`task add`, puis `+LATEST export`) : elles passent une a une.
_verrou_ecriture = threading.RLock()


def ecriture(route):
    """Route qui ecrit dans la base : a poser sous `@app.post(...)` et semblables."""
    @functools.wraps(route)
    def sous_verrou(*args, **kwargs):
        with _verrou_ecriture:
            return route(*args, **kwargs)
    sous_verrou.ecriture = True
    return sous_verrou


def log_command(command):
    """Log the command to the debug file with a timestamp"""
    timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    with open(DEBUG_FILE, 'a', encoding='utf-8') as f:
        f.write(f"[{timestamp}] {command}\n")


def windows_acp_encoding():
    """Encodage ANSI (ACP) du processus sous Windows, None ailleurs ou si deja UTF-8."""
    if os.name != 'nt':
        return None
    import ctypes
    acp = ctypes.windll.kernel32.GetACP()
    return None if acp == 65001 else f'cp{acp}'


def argv_for_task_exe(command, acp=None):
    """Prepare une ligne de commande pour que task.exe recoive de l'UTF-8 exact.

    task.exe (Windows) lit ses arguments en codepage ANSI puis les traite comme de
    l'UTF-8 : "e" accentue arrive en 0xE9, octet de tete d'une sequence a 3 octets, qui
    avale les deux octets suivants (parfois hors du tampon, d'ou un echec selon le
    texte : "integre" accentue en fin de description -> "Unknown error"). On lui
    envoie donc les octets UTF-8 reinterpretes dans l'ACP : la conversion du systeme
    les restitue tels quels a task.exe, qui les lit alors correctement.
    Sans effet sous Linux, en ACP UTF-8 ou pour une commande ASCII.
    """
    if command.isascii():
        return command
    acp = acp or windows_acp_encoding()
    if not acp:
        return command
    out = []
    for byte in command.encode('utf-8'):
        try:
            out.append(bytes([byte]).decode(acp))
        except UnicodeDecodeError:
            out.append(chr(byte))  # octet non defini dans l'ACP (0x81, 0x8D...)
    return ''.join(out)


def erreur_taskwarrior(stderr):
    """Le message d'erreur de Taskwarrior, sans ses lignes d'information
    ("TASKRC override: ...", "Configuration override ...")."""
    lignes = [l.strip() for l in (stderr or '').splitlines()
              if l.strip() and not l.startswith(('TASKRC override', 'TASKDATA override',
                                                  'Configuration override'))]
    return '\n'.join(lignes) or 'Taskwarrior a refuse la modification.'


def _tuer_arbre(processus):
    """Arrete la commande et ses enfants. Tuer cmd.exe seul laisserait `task` tourner."""
    if os.name == 'nt':
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(processus.pid)],
                       capture_output=True, stdin=subprocess.DEVNULL)
    else:
        try:
            os.killpg(processus.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def _lancer(command):
    """Lance la commande ; leve TimeoutExpired apres TASK_TIMEOUT, une fois tout arrete.

    L'entree est fermee : a une question sans reponse, Taskwarrior prend « non ». Ouverte,
    il attendait pour toujours, verrou d'ecriture garde (test_recurrence.py)."""
    processus = subprocess.Popen(
        argv_for_task_exe(command), shell=True, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        # L'encodage est impose : TaskWarrior ecrit de l'UTF-8, alors que `text=True`
        # seul decoderait avec l'encodage local (cp1252 sous Windows) et rendrait les
        # accents en mojibake -- "Tache" accentuee ressortait en "TA^che".
        encoding='utf-8', errors='replace',
        env=_TW_ENV, start_new_session=os.name != 'nt')
    try:
        stdout, stderr = processus.communicate(timeout=TASK_TIMEOUT)
    except subprocess.TimeoutExpired:
        _tuer_arbre(processus)
        try:
            processus.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        raise
    return subprocess.CompletedProcess(command, processus.returncode, stdout, stderr)


def run_task_command(command):
    """Execute a TaskWarrior command and return the result"""
    try:
        # Ensure we're using the task command
        if not command.startswith('task'):
            command = f'task {command}'
        
        # Always log the command for debugging purposes
        log_command(command)
        
        if DEVELOPER_MODE:
            # In developer mode, just log the command without executing it
            return CommandResult(
                success=True,
                stdout=f'[DEV MODE] Command logged to {DEBUG_FILE}: {command}',
                stderr='',
                returncode=0
            )
        
        # Normal execution when not in developer mode
        result = _lancer(command)
        return CommandResult(
            success=result.returncode == 0,
            stdout=result.stdout,
            stderr=result.stderr,
            returncode=result.returncode
        )
    except subprocess.TimeoutExpired:
        return CommandResult(
            success=False,
            stdout='',
            stderr=(
                f"Commande interrompue apres {TASK_TIMEOUT} s. "
                "Un hook attend peut-etre une saisie au terminal : "
                "relancez cette commande dans un terminal pour voir ce qu'elle demande."
            ),
            returncode=-1
        )
    except Exception as e:
        return CommandResult(
            success=False,
            stdout='',
            stderr=str(e),
            returncode=-1
        )


def text_field_gaps(task, expected):
    """Compare les champs texte stockes a ceux demandes, et renvoie les ecarts."""
    gaps = {}
    for field, wanted in expected.items():
        if wanted is None:
            continue
        if field == 'tags':
            if set(task.get('tags') or []) != set(wanted):
                gaps['tags'] = list(wanted)
        elif task.get(field, '') != wanted:
            gaps[field] = wanted
    return gaps


def repair_text_fields(task, expected):
    """Reecrit les champs texte que TaskWarrior n'a pas stockes tels qu'ils ont ete demandes.

    Sous Windows, task.exe corrompt le non-ASCII passe dans ses arguments : une
    description "Tache" accentuee ressort mutilee. Son moteur gere pourtant tres bien
    l'UTF-8 -- `task import` depuis un fichier UTF-8 restitue la valeur intacte. On
    repare donc apres coup, par ce canal.
    Voir openspec/changes/fix-nonascii-argv-windows/proposal.md

    Sous Linux les arguments preservent l'UTF-8 : aucun ecart n'est constate et cette
    fonction ne lance aucune commande.

    Renvoie la tache reexportee si une reparation a eu lieu, sinon None.
    """
    gaps = text_field_gaps(task, expected)
    task_uuid = task.get('uuid')
    if not gaps or not task_uuid:
        return None

    # 'id' et 'urgency' sont calcules par TaskWarrior : on ne les reinjecte pas.
    payload = {k: v for k, v in task.items() if k not in ('id', 'urgency')}
    payload.update(gaps)

    path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='w', suffix='.json', encoding='utf-8', delete=False
        ) as handle:
            json.dump([payload], handle, ensure_ascii=False)
            path = handle.name

        if not run_task_command(f'task import "{path}"').success:
            return None

        export_result = run_task_command(f'task {task_uuid} export')
        if export_result.success and export_result.stdout.strip():
            repaired = json.loads(export_result.stdout)
            if repaired:
                return repaired[0]
    except (OSError, ValueError) as e:
        print(f"Echec de la reparation des champs texte: {e}")
    finally:
        if path:
            try:
                os.unlink(path)
            except OSError:
                pass
    return None


_ESTTIME_H_MIN = re.compile(r'^\s*(\d+)\s*h\s*(\d+)\s*(?:min|m)?\s*$', re.IGNORECASE)


def normaliser_esttime(valeur):
    """Reecrit `1h30` (et `1h30min`) en `1h+30min`, seule forme composee que Taskwarrior accepte.

    Mesure du 2026-10-06 (fork 3.5.0.6) : `1h30` et `1h30min` sont refuses (code 2),
    `1h+30min` est stocke PT1H30M. Toute autre valeur passe telle quelle : Taskwarrior
    la valide et l'API renvoie son message d'erreur.
    """
    m = _ESTTIME_H_MIN.match(valeur or '')
    if not m:
        return valeur
    return f'{int(m.group(1))}h+{int(m.group(2))}min'


def cleaned_tags(tags):
    """Normalise une liste de tags comme le font les commandes d'ecriture."""
    if tags is None:
        return None
    return [tag.strip() for tag in tags if tag and tag.strip()]


def verifier_tags(tags):
    """Refuse (400) tout tag qu'on ne peut pas passer en `+tag`, avant toute commande.

    shell=True interdit les caracteres de controle shell. Et Taskwarrior ne lit
    `+xxx` comme un tag que si `xxx` commence par une lettre : `+3D` part dans la
    description (en modify, il l'ecrase). Un seul tag invalide bloque tout.
    """
    for tag in tags:
        tag = tag or ""
        if not re.fullmatch(r"[\w.-]+", tag) or not tag[0].isalpha():
            raise HTTPException(
                status_code=400,
                detail=f"Tag invalide : {tag!r} (doit commencer par une lettre)"
            )


def _chemin_normalise(chemin):
    return os.path.normcase(os.path.abspath(os.path.expanduser(chemin.strip())))


def base_autorisee(data_location, racine, base_prod, dossier_prod):
    """Vrai sauf si `data_location` est sous la prod et le code hors du dossier de prod."""
    base = _chemin_normalise(data_location)
    prod = _chemin_normalise(base_prod)
    vise_la_prod = base == prod or base.startswith(prod + os.sep)
    return not vise_la_prod or _chemin_normalise(racine) == _chemin_normalise(dossier_prod)


def verifier_isolation_prod(racine=None, base_prod=BASE_PROD, dossier_prod=DOSSIER_PROD):
    """Refuse de demarrer sur la vraie base depuis un autre dossier que celui de prod.

    TASKDATA herite l'emporte sur le data.location du taskrc : c'est lui qu'on juge.
    """
    racine = racine or os.path.dirname(os.path.abspath(__file__))
    data_location = os.environ.get('TASKDATA')
    if not data_location:
        resultat = run_task_command('task _get rc.data.location')
        data_location = resultat.stdout.strip()
    if data_location and not base_autorisee(data_location, racine, base_prod, dossier_prod):
        raise RuntimeError(
            f"Base de prod ({data_location}) visee depuis {racine} : refus de demarrer. "
            f"La prod ne se sert que depuis {dossier_prod} (Webtaskmanager-prod.ps1) ; "
            f"pour developper, TASKRC=C:/Users/irpaui/taskwarrior-dev/taskrc.")


# Create FastAPI app with lifespan management
@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan manager"""
    # Startup
    if not DEVELOPER_MODE:
        verifier_isolation_prod()
    check_result = run_task_command('task version')
    if not check_result.success:
        print("Warning: TaskWarrior doesn't seem to be installed or accessible")
        print("Please install TaskWarrior: sudo apt-get install taskwarrior")
    else:
        print("TaskWarrior found:", check_result.stdout.split('\n')[0])
    
    print("Starting TaskWarrior Web UI with FastAPI...")
    print(f"Access the interface at: http://localhost:{PORT}")
    print(f"FastAPI docs available at: http://localhost:{PORT}/docs")

    veille = asyncio.create_task(_veiller_agenda()) if AGENDA_AUTO else None

    yield
    
    # Shutdown
    if veille:
        veille.cancel()
    print("Shutting down TaskWarrior Web UI...")


# Create FastAPI app instance
app = FastAPI(
    title="TaskWarrior Web UI",
    description="A FastAPI backend for TaskWarrior task management",
    version="1.0.0",
    lifespan=lifespan
)

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount static files
app.mount("/static", StaticFiles(directory=".", html=True), name="static")


# API Endpoints

# Le template de carte vit dans task-card-templates.html. Sans injection, chaque
# page devait l'aller chercher par fetch, ce qui ouvrait une course avec son
# premier rendu. Une page qui porte le marqueur ci-dessous recoit le template
# directement dans son HTML : plus de requete, donc plus de course possible.
#
# Le marqueur est explicite et greppable : c'est la page qui demande, le serveur
# ne decide pas a sa place.
TEMPLATE_MARKER = '<!-- task-card-templates -->'
TEMPLATE_SOURCE = 'task-card-templates.html'

_tpl_cache = None
_tpl_cache_mtime = None


def carte_template_html():
    """Renvoie le bloc <template id="task-card-full"> du fichier source."""
    global _tpl_cache, _tpl_cache_mtime
    try:
        mtime = os.path.getmtime(TEMPLATE_SOURCE)
    except OSError:
        print(f"Avertissement : {TEMPLATE_SOURCE} introuvable, injection ignoree")
        return ''
    if _tpl_cache is not None and mtime == _tpl_cache_mtime:
        return _tpl_cache

    with open(TEMPLATE_SOURCE, encoding='utf-8') as handle:
        contenu = handle.read()
    trouve = re.search(r'<template\s+id="task-card-full".*?</template>', contenu, re.S)
    if not trouve:
        print(f"Avertissement : aucun <template id=\"task-card-full\"> dans {TEMPLATE_SOURCE}")
    _tpl_cache = trouve.group(0) if trouve else ''
    _tpl_cache_mtime = mtime
    return _tpl_cache


def page_html(chemin):
    """Sert une page HTML, en y injectant le template si elle le demande."""
    with open(chemin, encoding='utf-8') as handle:
        html = handle.read()
    if TEMPLATE_MARKER in html:
        html = html.replace(TEMPLATE_MARKER, carte_template_html(), 1)
    # Meme politique de cache que les autres fichiers : revalidation imposee.
    return HTMLResponse(content=html, headers={"Cache-Control": "no-cache"})


@app.get("/", response_class=HTMLResponse)
async def read_root():
    """Page d'accueil. La liste des taches est servie a /index.html (catch-all)."""
    try:
        return page_html("accueil.html")
    except FileNotFoundError:
        return HTMLResponse(content="<h1>TaskWarrior Web UI</h1><p>Welcome to the TaskWarrior Web Interface</p>", status_code=200)


def empreinte_base():
    """L'empreinte de la base pending, ou None si elle n'a pas pu etre lue.

    Appelle `task status:pending export` par `run_task_command` : sous
    DEVELOPER_MODE, la sortie est du texte de log, pas du JSON -- ce n'est pas
    une erreur qui remonte, juste une empreinte qu'on ne sait pas prendre.
    """
    resultat = run_task_command(f'{SANS_HERITAGE} status:pending export')
    if not resultat.success:
        return None
    try:
        taches = json.loads(resultat.stdout)
    except (json.JSONDecodeError, TypeError):
        return None
    return plan_runner.empreinte(taches)


_NOM_PROJET = re.compile(r"[\w.-]+")


def perimetre_du_calcul(corps):
    """Valide le corps de /api/plan/calculer. Rend (projets, horizon) ou leve ValueError.

    Un nom de projet va tel quel dans un filtre Taskwarrior : lettres, chiffres,
    `_`, `-` et `.` seulement. L'horizon est un entier strict de 1 a 90.
    """
    if corps is None:
        return [], None
    if not isinstance(corps, dict):
        raise ValueError("corps invalide : objet JSON attendu")
    projets = corps.get("projets") or []
    if not isinstance(projets, list):
        raise ValueError("projets : liste attendue")
    for nom in projets:
        if not isinstance(nom, str) or not _NOM_PROJET.fullmatch(nom):
            raise ValueError("nom de projet invalide : {!r} (lettres, chiffres, "
                             "_ - . seulement)".format(nom))
    horizon = corps.get("horizon_detaille")
    if horizon is not None and (isinstance(horizon, bool)
                                or not isinstance(horizon, int)
                                or not 1 <= horizon <= 90):
        raise ValueError("horizon_detaille : entier de 1 a 90 attendu")
    return projets, horizon


@app.post("/api/plan/calculer")
async def calculer_plan(request: Request):
    """Lance l'ordonnanceur en tache de fond et republie `plan.json`.

    N'ECRIT RIEN dans Taskwarrior : la ligne de commande construite par
    `plan_runner` ne porte aucun drapeau d'ecriture, et un test verifie cette
    ligne elle-meme. C'est ce qui fait de ce bouton un dry-run.

    Rend la main tout de suite -- la resolution prend de 30 s a 2 minutes --
    et l'avancement se lit sur `/api/plan/etat`. L'empreinte de la base est
    prise ici, juste avant de lancer, pour que Valider puisse verifier plus
    tard qu'elle n'a pas change entre-temps.

    Corps JSON optionnel `{projets, horizon_detaille}` : voir
    `perimetre_du_calcul`. Un perimetre invalide est refuse sans rien lancer.
    """
    brut = await request.body()
    corps = None
    if brut.strip():
        try:
            corps = json.loads(brut)
        except ValueError:
            return ResponseModel(success=False, error="corps JSON illisible")
    try:
        projets, horizon = perimetre_du_calcul(corps)
    except ValueError as erreur:
        return ResponseModel(success=False, error=str(erreur))
    return await asyncio.to_thread(_lancer_calcul, projets, horizon)


def _lancer_calcul(projets, horizon):
    if AGENDA_AUTO and plan_runner.etat()["statut"] not in _STATUTS_OCCUPES:
        passe_automatique()
    accepte, resultat = plan_runner.lancer(
        empreinte=empreinte_base(), projets=projets, horizon_detaille=horizon)
    if not accepte:
        return ResponseModel(success=False, error=resultat)
    _modifier_etat_agendas(recalculer=False)
    return ResponseModel(success=True, data=resultat)


@app.post("/api/plan/valider")
@ecriture
def valider_plan():
    """Ecrit dans Taskwarrior exactement le plan affiche (`--appliquer`).

    Refuse (409) si : un calcul ou une validation est en cours ; aucun calcul
    termine dans cette session (ou son empreinte est illisible) ; le fichier
    de plan est absent ; la base a change depuis le calcul. Un echec de
    l'ecriture (code de retour non nul) remonte en 500.
    """
    statut_courant = plan_runner.etat()["statut"]
    if statut_courant in ("en_cours", "validation"):
        raise HTTPException(status_code=409,
                            detail="Un calcul ou une validation est déjà en "
                                  "cours ; attendez qu'il finisse.")

    empreinte_calcul = plan_runner.empreinte_du_calcul()
    if statut_courant != "termine" or empreinte_calcul is None:
        raise HTTPException(status_code=409,
                            detail="Aucun plan calculé à valider : lancez "
                                  "d'abord un calcul.")

    if not os.path.exists(plan_runner.SORTIE):
        raise HTTPException(status_code=409,
                            detail="Aucun plan à valider : le fichier de "
                                  "plan est introuvable.")

    # Le statut est celui de la passe 1 (CP-SAT) ; la passe 2 (opportuniste)
    # peut placer des blocs meme si la passe 1 a echoue, donc on ne se fie
    # jamais a la presence/absence de blocs pour decider.
    with open(plan_runner.SORTIE, encoding="utf-8") as fichier_plan:
        statut_plan = json.load(fichier_plan).get("statut")
    if statut_plan in ("INFEASIBLE", "UNKNOWN", "MODEL_INVALID"):
        raise HTTPException(status_code=409,
                            detail="Le plan calculé est infaisable (statut "
                                  "{}) : impossible de le "
                                  "valider.".format(statut_plan))

    empreinte_actuelle = empreinte_base()
    if empreinte_actuelle is None or empreinte_actuelle != empreinte_calcul:
        raise HTTPException(status_code=409,
                            detail="La base a changé depuis le calcul : "
                                  "recalculez avant de valider.")

    code, stdout, stderr = plan_runner.valider()
    if code != 0:
        raise HTTPException(status_code=500,
                            detail=(stderr or "").strip()
                                  or "code de retour {}".format(code))
    try:
        donnees = json.loads(stdout)
    except (json.JSONDecodeError, TypeError):
        raise HTTPException(status_code=500,
                            detail="Réponse illisible du planificateur.")
    return ResponseModel(success=True, data=donnees)


@app.get("/api/plan/etat")
async def etat_plan():
    """Ou en est le calcul : inactif, en_cours, termine ou echec.

    Un echec porte son message : un plan qui n'a pas ete calcule ne doit pas
    ressembler a un plan vide.
    """
    return ResponseModel(success=True, data=plan_runner.etat())


@app.get("/api/tasks/planned")
def get_planned_tasks():
    """Get all planned tasks (with scheduled date) in JSON format"""
    result = run_task_command('task scheduled.not: export')
    
    if result.success:
        try:
            tasks_data = json.loads(result.stdout)
            return ResponseModel(
                success=True,
                data=tasks_data
            )
        except json.JSONDecodeError as e:
            return ResponseModel(
                success=False,
                error=f'JSON decode error: {str(e)}',
                stdout=result.stdout,
                stderr=result.stderr
            )
    else:
        return ResponseModel(
            success=False,
            error='Error retrieving planned tasks',
            stderr=result.stderr
        )


# Statuts exposes par la barre de boutons, traduits en filtres TaskWarrior.
STATUS_FILTERS = {
    'pending': 'status:pending',
    'waiting': 'status:waiting',
    'completed': 'status:completed',
    'deleted': 'status:deleted',
}

_recur_filter = None


def get_recurrence_filter():
    """Filtre correspondant au statut 'recurring'.

    Le hook « recurrence-overhaul » range la recurrence dans un champ
    personnalise, annonce par `recurrence.field` ; sinon c'est le +RECURRING
    standard. Resolu paresseusement et mis en cache : la PR d'origine le
    calculait a l'import du module, par un subprocess direct qui contournait
    DEVELOPER_MODE -- donc une vraie commande `task` executee sous pytest.
    """
    global _recur_filter
    if _recur_filter is not None:
        return _recur_filter
    valeur = '+RECURRING'
    result = run_task_command('task _show')
    if result.success:
        for line in result.stdout.splitlines():
            if line.startswith('recurrence.field='):
                champ = line.split('=', 1)[1].strip()
                if champ and champ != 'recur':
                    valeur = champ + '.any:'
                break
    _recur_filter = valeur
    return valeur


def build_task_filter(statuses, filter_text='', context_expr=''):
    """Assemble le filtre TaskWarrior, chaque terme en un seul argument quote.

    Le quoting n'est pas cosmetique : `run_task_command` passe par un shell, et
    des parentheses nues sont une erreur de syntaxe pour /bin/sh sous Termux.
    """
    parts = []
    for statut in statuses:
        if statut == 'recurring':
            parts.append(get_recurrence_filter())
        elif statut in STATUS_FILTERS:
            parts.append(STATUS_FILTERS[statut])
    if not parts:
        parts = ['status:pending']

    expression = parts[0] if len(parts) == 1 else '(' + ' or '.join(parts) + ')'

    morceaux = []
    if context_expr:
        # Filtre en ligne plutot que `rc.context=` : l'etat de TaskWarrior
        # n'est jamais modifie par une consultation web.
        morceaux.append('"(%s)"' % context_expr)
    morceaux.append('"%s"' % expression)
    if filter_text:
        morceaux.append('"description.contains:%s"' % filter_text)
    return ' '.join(morceaux)


def _deux_exports(filtre):
    """Les taches de `filtre`, et le graphe des taches ouvertes dont depend leur urgence
    (`urgences.heriter`). Deux lectures, lancees ensemble."""
    with ThreadPoolExecutor(1) as fil:
        graphe = fil.submit(
            run_task_command, f'{TASK_LECTURE} {urgences.FILTRE_OUVERTES} export')
        return run_task_command(f'{SANS_HERITAGE} {filtre} export'), graphe.result()


@app.get("/api/tasks")
def get_tasks(
    status: str = "pending",
    context: str = "",
    filter_text: str = Query("", alias="filter"),
):
    """Taches au format JSON, filtrees par statut, contexte et texte."""
    statuses = [s.strip() for s in status.split(",") if s.strip()]
    # Le texte libre est reduit a un jeu de caracteres sur : il finit dans
    # une commande shell, et un guillemet suffirait a en sortir.
    filter_text = re.sub(r"[^\w\s\-\.]", "", filter_text.strip())[:80]
    context_expr = get_context_filters().get(context.strip(), "") if context.strip() else ""

    filtre = build_task_filter(statuses, filter_text, context_expr)
    result, graphe = _deux_exports(filtre)
    if result.success and not graphe.success:
        result = graphe

    if result.success:
        try:
            tasks_data = json.loads(result.stdout)
            urgences.heriter(tasks_data, json.loads(graphe.stdout or '[]'))
            tasks_data = [t for t in tasks_data if not semaine.est_bloc(t)]
            # Sort tasks by urgency in descending order
            tasks_data.sort(key=lambda x: x.get('urgency', 0), reverse=True)
            return ResponseModel(
                success=True,
                tasks=tasks_data
            )
        except json.JSONDecodeError as e:
            return ResponseModel(
                success=False,
                error=f'JSON decode error: {str(e)}',
                stdout=result.stdout,
                stderr=result.stderr
            )
    else:
        return ResponseModel(
            success=False,
            error='Error retrieving tasks',
            stderr=result.stderr
        )


def _parse_depends(brut):
    """Normalise le champ depends : liste d'uuid (Taskwarrior 3) ou chaine
    separee par des virgules (Taskwarrior 2). Renvoie toujours une liste."""
    if not brut:
        return []
    if isinstance(brut, list):
        return brut
    if isinstance(brut, str):
        return [u.strip() for u in brut.split(",") if u.strip()]
    return []


def _dans_projet(project_tache, projet):
    """Frontiere de point, insensible a la casse : project_tache == projet
    ou sous-projet de projet."""
    if not project_tache:
        return False
    tache_min = project_tache.lower()
    projet_min = projet.lower()
    return tache_min == projet_min or tache_min.startswith(projet_min + ".")


def construire_graphe(taches, projet):
    """Fonction pure : export pending (liste de dicts) + nom de projet (ou
    liste de noms, dont on prend l'union) -> dict de reponse pour GET /api/graphe.

    Regles (voir test_graphe.py) :
    - noeuds du projet : project == projet ou sous-projet, frontiere de point ;
    - voisins directs (predecesseur ou successeur via depends) hors projet
      inclus avec dans_projet=false, sans voisin de voisin ;
    - aretes seulement entre deux noeuds presents dans le resultat ;
    - tri des noeuds par (project, description), insensible a la casse.
    """
    projets = [projet] if isinstance(projet, str) else list(projet)
    par_uuid = {t["uuid"]: t for t in taches if "uuid" in t}

    uuids_projet = {uuid for uuid, t in par_uuid.items()
                    if any(_dans_projet(t.get("project"), p) for p in projets)}

    # Voisins directs : un hop seulement, dans un sens ou dans l'autre, a
    # partir d'une tache du projet. Ne pas etendre a partir d'un voisin.
    voisins = set()
    for uuid, t in par_uuid.items():
        for dep in _parse_depends(t.get("depends")):
            if dep not in par_uuid:
                continue
            dep_dans_projet = dep in uuids_projet
            tache_dans_projet = uuid in uuids_projet
            if tache_dans_projet and not dep_dans_projet:
                voisins.add(dep)
            elif dep_dans_projet and not tache_dans_projet:
                voisins.add(uuid)

    inclus = uuids_projet | voisins

    noeuds = []
    for uuid in inclus:
        t = par_uuid[uuid]
        tags = t.get("tags") or []
        noeuds.append({
            "uuid": uuid,
            "description": t.get("description"),
            "project": t.get("project"),
            "estTime": t.get("estTime"),
            "due": t.get("due"),
            "externe": "external" in tags,
            "fige": "fixed" in tags,
            "dans_projet": uuid in uuids_projet,
            "reunion": bool(t.get("agendaId")),
            "recurrente": bool(t.get("parent")),
        })
    noeuds.sort(key=lambda n: ((n["project"] or "").lower(), (n["description"] or "").lower()))

    aretes = []
    for uuid, t in par_uuid.items():
        if uuid not in inclus:
            continue
        for dep in _parse_depends(t.get("depends")):
            if dep in inclus:
                aretes.append({"de": dep, "vers": uuid})

    return {
        "projet": projets[0] if projets else "",
        "projets": projets,
        "noeuds": noeuds,
        "aretes": aretes,
    }


@app.get("/api/graphe")
def get_graphe(projet: List[str] = Query(...)):
    """Graphe des dependances autour d'un ou plusieurs projets (et leurs
    sous-projets) : `projet` peut etre repete, on prend l'union.

    Le filtrage par projet se fait en Python sur l'export pending complet,
    pas via un filtre project: envoye a Taskwarrior (cf. test_graphe.py).
    """
    projets = [p.strip() for p in projet if p.strip()]
    if not projets:
        raise HTTPException(status_code=400, detail="Le parametre projet est requis")

    result = run_task_command(f'{SANS_HERITAGE} status:pending export')
    if not result.success:
        raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {result.stderr}")

    try:
        taches = json.loads(result.stdout)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=500, detail=f"JSON decode error: {str(e)}")

    return construire_graphe(taches, projets)


class ImportCsvRequest(BaseModel):
    """Corps attendu par les routes d'import CSV."""
    csv: str
    partiel: bool = False


def _existantes_pour_import():
    """Lit l'export complet (tous statuts), pour la resolution des references
    de `import_csv.analyser` (prefixes hexadecimaux, fusion). Sans filtre de
    statut : une tache completed ou deleted doit rester visible a la fusion,
    sinon `task import` la rouvrirait en pending. Lecture seule."""
    result = run_task_command("task export")
    if not result.success:
        raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {result.stderr}")
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=500, detail=f"JSON decode error: {str(e)}")


@app.post("/api/import/apercu")
def import_csv_apercu(requete: ImportCsvRequest):
    """Analyse un CSV sans rien ecrire : renvoie taches, erreurs et graphe.

    N'appelle jamais `task import` -- seule la lecture de l'existant, via
    `_existantes_pour_import()`, est effectuee.
    """
    existantes = _existantes_pour_import()
    resultat = import_csv.analyser(requete.csv, existantes)

    uuids_existants = {t["uuid"] for t in existantes if "uuid" in t}
    taches = []
    for tache in resultat.taches:
        taches.append({
            **tache,
            "ligne": resultat.lignes.get(tache["uuid"]),
            "nouvelle": tache["uuid"] not in uuids_existants,
        })

    noeuds = [
        {"uuid": tache["uuid"], "description": tache.get("description")}
        for tache in resultat.taches
    ]

    if resultat.erreurs:
        selection = import_csv.selection_partielle(resultat)
    else:
        selection = import_csv.SelectionPartielle(resultat.taches, [])

    return {
        "taches": taches,
        "erreurs": resultat.erreurs,
        "graphe": {"noeuds": noeuds, "aretes": resultat.aretes},
        "importables": len(selection.taches),
        "ecartees": selection.ecartees,
    }


@app.post("/api/import")
@ecriture
def import_csv_route(requete: ImportCsvRequest):
    """Importe un CSV : 400 sans ecriture si erreurs d'analyse, sinon UNE
    commande `task import` sur un fichier temporaire JSON."""
    existantes = _existantes_pour_import()
    resultat = import_csv.analyser(requete.csv, existantes)

    a_importer = resultat.taches
    ecartees = []
    if resultat.erreurs:
        if not requete.partiel:
            raise HTTPException(status_code=400, detail={"erreurs": resultat.erreurs})
        selection = import_csv.selection_partielle(resultat)
        if not selection.taches:
            raise HTTPException(status_code=400, detail={"erreurs": resultat.erreurs})
        a_importer = selection.taches
        ecartees = selection.ecartees

    uuids_existants = {t["uuid"] for t in existantes if "uuid" in t}
    creees = sum(1 for t in a_importer if t["uuid"] not in uuids_existants)
    mises_a_jour = len(a_importer) - creees

    chemin = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", encoding="utf-8", delete=False
        ) as handle:
            json.dump(a_importer, handle, ensure_ascii=False)
            chemin = handle.name

        resultat_import = run_task_command(f'task import "{chemin}"')
    finally:
        if chemin:
            try:
                os.unlink(chemin)
            except OSError:
                pass

    if not resultat_import.success:
        raise HTTPException(
            status_code=502,
            detail=f"Erreur Taskwarrior : {resultat_import.stderr}",
        )

    return {"success": True, "creees": creees, "mises_a_jour": mises_a_jour,
            "ecartees": ecartees}


# Modele telechargeable depuis import.html (#import-modele-lien). Contenu
# identique a EXEMPLE_CSV de test_import_csv.py -- garde en synchronisation
# manuelle, verifie par test_modele_import.py (0 erreur, 5 taches via
# import_csv.analyser). Route dediee plutot que fichier statique servi par le
# catch-all : garantit le Content-Type text/csv independamment de la table
# mimetypes de l'OS (voir le catch-all plus bas, qui utiliserait FileResponse
# et laisserait deviner le type).
# Derive de EXEMPLE_CSV, plus une tache a plusieurs tags pour montrer la syntaxe.
MODELE_IMPORT_CSV = (
    "ref;description;projet;tags;estTime;due;scheduled;priorite;depend_de\n"
    "devis;Demander 3 devis;NPD.Orion.achats;pro;2h;;;M;\n"
    "attente;Reponse fournisseurs;NPD.Orion.achats;external;10j;;;;devis\n"
    "choix;Choisir le fournisseur;NPD.Orion.achats;pro;1h;;;;attente\n"
    "cde;Passer la commande;NPD.Orion.commandes;pro;1h;30/10/2026;;H;choix\n"
    "plan;Plan de montage;NPD.Orion;pro,revue;4h;;;;devis, choix\n"
)


@app.get("/modele-import.csv")
def get_modele_import_csv():
    return Response(content=MODELE_IMPORT_CSV, media_type="text/csv; charset=utf-8")


# Manifeste de la PWA (contrat : test_pwa.py). Route dediee pour la meme raison
# que le modele CSV : le type `application/manifest+json` ne figure pas dans la
# table mimetypes de Windows. Pas de service worker : Chrome n'en exige plus pour
# installer, et un cache hors ligne contredirait le `no-cache` du catch-all.
# theme_color = couleur de la barre de navigation (nav.js) ; reprise dans le
# <meta name="theme-color"> de chaque page.
MANIFESTE_PWA = {
    "name": "WebTaskManager",
    "short_name": "Tâches",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "theme_color": "#2c3e50",
    "background_color": "#2c3e50",
    "icons": [
        {"src": "/icons/icone-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
        {"src": "/icons/icone-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
        {"src": "/icons/icone-masquable-512.png", "sizes": "512x512", "type": "image/png",
         "purpose": "maskable"},
    ],
}


@app.get("/manifest.webmanifest")
def get_manifeste_pwa():
    return Response(content=json.dumps(MANIFESTE_PWA, ensure_ascii=False),
                    media_type="application/manifest+json; charset=utf-8",
                    headers={"Cache-Control": "no-cache"})


@app.get("/api/projects")
def get_projects():
    """Get all unique projects from TaskWarrior, including completed tasks"""
    result = run_task_command('task _projects')
    
    if result.success:
        try:
            # Split the output by newlines and filter out empty lines
            projects = [p.strip() for p in result.stdout.split('\n') if p.strip()]
            return ResponseModel(
                success=True,
                projects=projects
            )
        except Exception as e:
            return ResponseModel(
                success=False,
                error=f'Failed to parse projects: {str(e)}'
            )
    else:
        return ResponseModel(
            success=False,
            error=result.stderr
        )


# Cache de la liste des contextes. `task _show` dumpe toute la configuration,
# ce qui est cher pour une donnee qui ne change qu'a la main dans le taskrc.
_ctx_cache = {}
_ctx_cache_ts = 0.0


def get_context_filters():
    """Renvoie {nom: filtre de lecture} pour chaque contexte defini."""
    global _ctx_cache, _ctx_cache_ts
    if _ctx_cache_ts and (time.time() - _ctx_cache_ts) < CONTEXT_CACHE_TTL:
        return _ctx_cache
    result = run_task_command('task _show')
    filters = {}
    if result.success:
        for line in result.stdout.splitlines():
            m = re.match(r'^context\.(.+?)\.read=(.+)$', line)
            if m:
                filters[m.group(1)] = m.group(2)
    _ctx_cache, _ctx_cache_ts = filters, time.time()
    return filters


# Liste de saisie des tags : un tag cite dans docs/tags.md (`+nom`) est valide.
# La section « Historique des noms » liste d'anciens noms : elle est exclue.
CHEMIN_DOC_TAGS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'docs', 'tags.md')
_TAG_DOC_RE = re.compile(r'(?<![\w+])\+([A-Za-z][A-Za-z0-9_]*)')


@app.get("/api/tags")
async def get_tags():
    """Tags valides (documentes dans docs/tags.md), proposes a la saisie."""
    try:
        with open(CHEMIN_DOC_TAGS, encoding='utf-8') as f:
            texte = f.read()
    except OSError as e:
        return ResponseModel(success=False, error=f"docs/tags.md illisible : {e}")
    texte = texte.split('## Historique', 1)[0]
    tags = sorted(set(_TAG_DOC_RE.findall(texte)), key=str.lower)
    return ResponseModel(success=True, tags=tags)


@app.get("/api/contexts")
def get_contexts():
    """Contextes definis, leurs filtres, et celui qui est actif."""
    filters = get_context_filters()
    # Les contextes composites (nom contenant ':') sont de la plomberie interne
    # de TaskWarrior : ils n'ont pas a apparaitre dans l'interface.
    contexts = [nom for nom in filters if ':' not in nom]

    actif = run_task_command('task _get rc.context')
    return ResponseModel(
        success=True,
        contexts=contexts,
        filters=filters,
        active=actif.stdout.strip() if actif.success else '',
    )


# --- Synchronisation avec le serveur taskchampion (via tools/wtm.py) -------------

SYNC_ETAT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sync-etat.json')
_verrou_sync = threading.Lock()


def _taskrc_servi():
    return os.environ.get('TASKRC') or os.path.expanduser('~/.taskrc')


def _lire_derniere_sync():
    try:
        with open(SYNC_ETAT, encoding='utf-8') as f:
            derniere = json.load(f)
        return derniere if isinstance(derniere, dict) else None
    except (OSError, ValueError):
        return None


def _memoriser_sync(succes, message):
    derniere = {'quand': datetime.now().isoformat(timespec='seconds'),
                'succes': succes, 'message': message}
    chemin = SYNC_ETAT
    tmp = chemin + '.tmp'
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(derniere, f, ensure_ascii=False)
        os.replace(tmp, chemin)
    except OSError:
        pass


@app.post("/api/sync")
def synchroniser():
    """`task sync` sur la base servie, par wtm.synchro (forward adb, reprise 410)."""
    if plan_runner.etat()["statut"] == "validation":
        raise HTTPException(status_code=409,
                            detail="Une validation de plan est en cours ; attendez qu'elle finisse.")
    if not _verrou_sync.acquire(blocking=False):
        raise HTTPException(status_code=409,
                            detail="Une synchronisation est déjà en cours.")
    try:
        if os.environ.get('TASKDATA'):
            erreur = ("TASKDATA est posé : la synchro viserait une autre base que "
                      "celle servie. Utiliser TASKRC.")
            _memoriser_sync(False, erreur)
            return ResponseModel(success=False, error=erreur)
        racine = os.path.dirname(os.path.abspath(__file__))
        cible_prod = _chemin_normalise(racine) == _chemin_normalise(DOSSIER_PROD)
        try:
            with _verrou_ecriture:
                res = wtm.synchro(_taskrc_servi(), cible_prod=cible_prod)
        except wtm.WtmErreur as e:
            message = str(e)
            _memoriser_sync(False, message)
            return ResponseModel(success=False, error=message,
                                 data={"reprise": "wtm reprise" in message})
        _memoriser_sync(True, (res.get('sortie') or '').strip() or 'Synchronisation terminée.')
        return ResponseModel(success=True, data=res)
    finally:
        _verrou_sync.release()


@app.get("/api/sync/etat")
def etat_synchronisation():
    """Etat du serveur de synchro (lecture seule) et derniere tentative."""
    etat = dict(wtm.etat_synchro(_taskrc_servi()))
    etat["derniere"] = _lire_derniere_sync()
    return ResponseModel(success=True, data=etat)


# --- Agenda Outlook -> taches (agendas.py, outlook.py) --------------------------

AGENDAS_ETAT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'agendas-etat.json')
_STATUTS_OCCUPES = ("en_cours", "validation")
_verrou_agendas = threading.Lock()          # une seule passe a la fois
_verrou_etat_agendas = threading.Lock()     # le fichier d'etat seulement, jamais long


class AgendaOccupe(Exception):
    pass


def _lire_etat_agendas():
    etat = {"derniere": None, "derniere_reussie": None, "changements": [],
            "signalements": [], "provisoires": [], "recalculer": False}
    try:
        with open(AGENDAS_ETAT, encoding='utf-8') as f:
            etat.update(json.load(f))
    except (OSError, ValueError, TypeError):
        pass
    return etat


def _modifier_etat_agendas(nouveaux=(), **champs):
    """Ecrit `champs` et ajoute `nouveaux` aux changements pas encore vus."""
    with _verrou_etat_agendas:
        avant = _lire_etat_agendas()
        etat = {**avant, **champs}
        etat["changements"] = agendas.cumuler(etat["changements"], nouveaux)
        if etat == avant:
            return
        tmp = AGENDAS_ETAT + '.tmp'
        try:
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(etat, f, ensure_ascii=False)
            os.replace(tmp, AGENDAS_ETAT)
        except OSError as e:
            print(f"Etat de l'agenda non enregistre : {e}")


def _refuser_si_occupe():
    if plan_runner.etat()["statut"] in _STATUTS_OCCUPES:
        raise AgendaOccupe("Un calcul ou une validation est en cours ; attendez qu'il finisse.")
    if _verrou_sync.locked():
        raise AgendaOccupe("Une synchronisation est en cours ; attendez qu'elle finisse.")


def _passer_agenda():
    """Lit Outlook et ecrit les differences par UN `task import`. Rend le resultat de
    `agendas.comparer` ; leve ErreurOutlook, HTTPException ou AgendaOccupe."""
    _refuser_si_occupe()
    # Sans l'UDA, Taskwarrior importe et filtre sans rien dire, mais de travers.
    if run_task_command(f'task _get rc.uda.{agendas.UDA}.type').stdout.strip() != 'string':
        raise HTTPException(status_code=502, detail=(
            f"L'attribut {agendas.UDA} n'est pas déclaré dans le taskrc : ajouter "
            f"« uda.{agendas.UDA}.type=string »."))
    lecture = outlook.lire()
    # La lecture dure plusieurs secondes : un calcul a pu commencer entre-temps.
    with _verrou_ecriture:
        _refuser_si_occupe()
        taches = _exporter_json(f'{TASK_LECTURE} {agendas.FILTRE} export')
        resultat = agendas.comparer(lecture, taches, _horodatage_tw())
        if resultat["importer"]:
            _importer_taches(resultat["importer"])
    return resultat


def _passe_memorisee():
    """Une passe, dont l'issue est gardee dans l'etat. Rend (resultat, erreur).
    A appeler avec `_verrou_agendas`."""
    quand = datetime.now().isoformat(timespec='seconds')
    ferme = False
    try:
        resultat = _passer_agenda()
    except AgendaOccupe:
        raise
    except HTTPException as e:
        erreur = e.detail
    except outlook.ErreurOutlook as e:
        erreur, ferme = str(e), isinstance(e, outlook.OutlookFerme)
    except Exception as e:
        erreur = f"Erreur inattendue : {e}"
    else:
        nouveaux = [c for c in resultat["changements"] if c["genre"] != "close"]
        _modifier_etat_agendas(
            nouveaux, derniere={"quand": quand, "succes": True, "message": "",
                                "outlook_ferme": False},
            derniere_reussie=quand, signalements=resultat["signalements"],
            provisoires=resultat["provisoires"],
            **({"recalculer": True} if nouveaux else {}))
        return resultat, None
    _modifier_etat_agendas(derniere={"quand": quand, "succes": False, "message": erreur,
                                     "outlook_ferme": ferme})
    return None, erreur


def passe_automatique():
    """Ne leve jamais. Attend la passe en cours ; passe son tour si un calcul, une
    validation ou une synchro occupe la base."""
    with _verrou_agendas:
        try:
            _passe_memorisee()
        except AgendaOccupe:
            pass


async def _veiller_agenda():
    while True:
        await asyncio.to_thread(passe_automatique)
        await asyncio.sleep(AGENDA_PERIODE)


@app.post("/api/agendas")
def lire_agenda():
    """Passe manuelle. 409 si une passe, un calcul, une validation ou une synchro court."""
    if not _verrou_agendas.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="L'agenda est déjà en cours de lecture.")
    try:
        resultat, erreur = _passe_memorisee()
    except AgendaOccupe as e:
        raise HTTPException(status_code=409, detail=str(e))
    finally:
        _verrou_agendas.release()
    if erreur:
        return ResponseModel(success=False, error=erreur)
    return ResponseModel(success=True, data={
        "changements": resultat["changements"], "signalements": resultat["signalements"]})


@app.get("/api/agendas/etat")
def etat_agendas():
    """Derniere lecture, changements pas encore vus, et s'il faut recalculer le plan."""
    return ResponseModel(success=True, data={**_lire_etat_agendas(), "automatique": AGENDA_AUTO})


@app.post("/api/agendas/vu")
def agendas_vus():
    """L'utilisateur a lu les changements."""
    _modifier_etat_agendas(changements=[], recalculer=False)
    return ResponseModel(success=True)


@app.get("/api/config")
async def get_client_config():
    """Reglages lus par le frontend.

    Reponse a plat plutot qu'un ResponseModel : nav.js lit directement
    `notification_timeout` a la racine, sans regarder `success`.
    """
    return {"notification_timeout": NOTIFICATION_TIMEOUT}


@app.get("/api/kanban/columns")
async def get_kanban_columns():
    """Colonnes du tableau Kanban, telles que configurees dans config.py."""
    return ResponseModel(success=True, columns=KANBAN_COLUMNS)


@app.post("/api/task/{task_id}/start")
@ecriture
def start_task(task_id: str):
    """Start a task"""
    result = run_task_command(f'task {task_id} start')
    return ResponseModel(
        success=result.success,
        message=result.stdout if result.success else result.stderr
    )


@app.post("/api/task/{task_id}/stop")
@ecriture
def stop_task(task_id: str):
    """Stop a task"""
    result = run_task_command(f'task {task_id} stop')
    return ResponseModel(
        success=result.success,
        message=result.stdout if result.success else result.stderr
    )


@app.post("/api/task/{task_id}/done")
@ecriture
def complete_task(task_id: str):
    """Mark a task as done. Si FERMER_JALONS_AUTO (desactive par defaut), ferme
    ensuite les jalons dont c'etait la derniere dependance en attente
    (decoupage.jalons_a_fermer, en cascade)."""
    uuid_termine = task_id if _est_uuid_canonique(task_id) else None
    if uuid_termine is None and FERMER_JALONS_AUTO:
        uuids = run_task_command(f'task {task_id} _uuids')
        lignes = uuids.stdout.split() if uuids.success else []
        if len(lignes) == 1 and _est_uuid_canonique(lignes[0]):
            uuid_termine = lignes[0]

    result = run_task_command(f'task {task_id} done')
    if not result.success:
        return ResponseModel(success=False, message=result.stderr)

    fermes = []
    if uuid_termine and FERMER_JALONS_AUTO:
        export = run_task_command(f'{SANS_HERITAGE} status:pending export')
        try:
            pending = json.loads(export.stdout) if export.success else []
        except json.JSONDecodeError:
            pending = []
        if isinstance(pending, list):
            for jalon in decoupage.jalons_a_fermer(uuid_termine, pending):
                if run_task_command(f'task {jalon} done').success:
                    fermes.append(jalon)

    return ResponseModel(
        success=True,
        message=result.stdout,
        data={"jalons_fermes": fermes} if fermes else None
    )


def _sans_question(portee='occurrence'):
    """Debut d'une ecriture dont on connait deja la reponse a « toutes les occurrences ? »."""
    return ('task rc.confirmation=off rc.recurrence.confirmation='
            + ('yes' if portee == 'toutes' else 'no'))


@app.delete("/api/task/{task_id}/delete")
@ecriture
def delete_task(task_id: str, portee: Portee = 'occurrence'):
    """Delete a task. `portee=toutes` supprime la serie et arrete la recurrence."""
    if any(agendas.est_verrouillee(t) for t in _exporter(task_id)):
        refus = agendas.message_verrou(["la suppression"])
        return ResponseModel(success=False, message=refus, error=refus)
    result = run_task_command(f'{_sans_question(portee)} {task_id} delete')
    return ResponseModel(
        success=result.success,
        message=result.stdout if result.success else result.stderr
    )


@app.put("/api/task/{task_id}/modify")
@ecriture
def modify_task(task_id: str, task_data: TaskModify):
    """Modify a task. `portee: toutes` etend la modification a la serie, dates exceptees."""
    modifications = []
    dates = []

    if task_data.tags is not None:
        verifier_tags(task_data.tags)

    # Une seule lecture de la tache, pour ce qui depend de son etat actuel.
    champs = {c: getattr(task_data, c) for c in ('scheduled', 'estTime')
              if getattr(task_data, c) is not None}
    if task_data.description and task_data.description.strip():
        champs['description'] = task_data.description
    if task_data.tags is not None:
        champs['tags'] = cleaned_tags(task_data.tags) or []
    actuelles = _exporter(task_id) if champs else []

    for tache in actuelles:
        refus = agendas.refus_de_modification(tache, {**tache, **champs})
        if refus:
            return ResponseModel(success=False, message=refus, error=refus)
    actuelle = actuelles[0] if actuelles else {}

    # L'editeur renvoie toujours la description, meme inchangee. La passer en
    # argument a task.exe echoue des qu'elle contient du non-ASCII ("12°") : on
    # ne la renvoie que si elle a reellement change.
    if 'description' in champs and champs['description'] != actuelle.get('description'):
        modifications.append(f'description:"{champs["description"]}"')

    if 'tags' in champs:
        # `task modify -TAGS` est un NO-OP sous Taskwarrior 3.5 : on ecrit le diff,
        # un -t par tag retire et un +t par tag ajoute, dans la meme commande.
        tags_actuels = actuelle.get('tags') or []
        modifications += [f'-{t}' for t in tags_actuels if t not in champs['tags']]
        modifications += [f'+{t}' for t in champs['tags'] if t not in tags_actuels]

    if task_data.due is not None:
        if task_data.due:
            dates.append(f'due:"{task_data.due}"')
        else:
            dates.append('due:')

    if task_data.scheduled is not None:
        if task_data.scheduled:
            dates.append(f'scheduled:"{task_data.scheduled}"')
        else:
            dates.append('scheduled:')

    if task_data.priority is not None:
        if task_data.priority:
            modifications.append(f'priority:{task_data.priority}')
        else:
            modifications.append('priority:')
            
    if task_data.project is not None:
        if task_data.project:
            modifications.append(f'project:{task_data.project}')
        else:
            modifications.append('project:')
            
    if task_data.estTime is not None:
        # Une chaine vide efface l'UDA, comme pour project et priority.
        modifications.append(f'estTime:{normaliser_esttime(task_data.estTime)}' if task_data.estTime else 'estTime:')

    if task_data.state is not None:
        # Une chaine vide efface l'UDA, comme pour project et priority.
        modifications.append(f'state:{task_data.state}' if task_data.state else 'state:')

    if modifications or dates:
        if task_data.portee == 'toutes' and modifications:
            # Etendue a la serie, une date mettrait toutes les occurrences au meme jour :
            # elle ne va qu'a celle-ci. En premier : refusee, elle ne laisse rien a moitie fait.
            lots = [('occurrence', dates), ('toutes', modifications)]
        else:
            lots = [('occurrence', modifications + dates)]
        for portee, morceaux in lots:
            if not morceaux:
                continue
            result = run_task_command(
                f'{_sans_question(portee)} {task_id} modify {" ".join(morceaux)}')
            if not result.success:
                break
        
        if result.success:
            # Export the modified task to get complete data
            export_result = run_task_command(f'task {task_id} export')
            if export_result.success and export_result.stdout.strip():
                try:
                    task = json.loads(export_result.stdout)
                    if task:  # Check that the task list is not empty
                        modified = task[0]
                        applied_description = (
                            task_data.description
                            if task_data.description and task_data.description.strip()
                            else None
                        )
                        repaired = repair_text_fields(modified, {
                            'description': applied_description,
                            'project': task_data.project,
                            'tags': cleaned_tags(task_data.tags),
                        })
                        return ResponseModel(
                            success=True,
                            message=result.stdout,
                            task=repaired or modified
                        )
                except (json.JSONDecodeError, IndexError) as e:
                    print(f"Error parsing task data: {e}")
                    return ResponseModel(
                        success=True,
                        message=result.stdout,
                        task=None
                    )
        
        return ResponseModel(
            success=result.success,
            message=result.stdout if result.success else result.stderr,
            # L'editeur n'affiche que `error` : sans lui, l'utilisateur ne voyait
            # que "Failed to update task" (ex. echeance d'une tache recurrente).
            error=None if result.success else erreur_taskwarrior(result.stderr),
            task=None
        )
    else:
        return ResponseModel(
            success=True,
            message='No changes to apply',
            task=None
        )


@app.post("/api/task/add")
@ecriture
def add_task(task_data: TaskCreate):
    """Add a new task"""
    if not task_data.description:
        raise HTTPException(status_code=400, detail="Description is required")
    
    command_parts = [f'add "{task_data.description}"']

    if task_data.tags:
        verifier_tags([t.strip() for t in task_data.tags if t and t.strip()])
        for tag in task_data.tags:
            if tag and tag.strip():
                command_parts.append(f'+{tag.strip()}')
    
    if task_data.due:
        command_parts.append(f'due:{task_data.due}')
    
    if task_data.scheduled:
        command_parts.append(f'scheduled:{task_data.scheduled}')
    
    if task_data.priority:
        command_parts.append(f'priority:{task_data.priority}')
    
    if task_data.project:
        command_parts.append(f'project:{task_data.project}')
    
    if task_data.estTime:
        command_parts.append(f'estTime:{normaliser_esttime(task_data.estTime)}')
    
    # Create the task without export to avoid export being included in the description
    command = f'task {" ".join(command_parts)}'
    create_result = run_task_command(command)
    
    # If creation succeeded, export the latest task created to get complete data
    if create_result.success:
        export_result = run_task_command('task +LATEST export')
        if export_result.success and export_result.stdout.strip():
            try:
                task = json.loads(export_result.stdout)
                if task:  # Check that the task list is not empty
                    created = task[0]
                    repaired = repair_text_fields(created, {
                        'description': task_data.description,
                        'project': task_data.project,
                        'tags': cleaned_tags(task_data.tags) or None,
                    })
                    return ResponseModel(
                        success=True,
                        message='Task created successfully',
                        task=repaired or created
                    )
            except (json.JSONDecodeError, IndexError) as e:
                print(f"Error parsing task data: {e}")
    
    # In case of error
    return ResponseModel(
        success=create_result.success if create_result else False,
        error=create_result.stderr if create_result and not create_result.success else 'Failed to create task',
        task=None
    )


# Un uuid canonique Taskwarrior, sans marge : c'est la seule forme admise pour
# tout identifiant qui finit dans la commande shell ci-dessous.
UUID_CANONIQUE_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
)


def _est_uuid_canonique(valeur):
    return bool(UUID_CANONIQUE_RE.fullmatch(valeur))


# Une date UTC compacte, comme l'ordonnanceur l'ecrit : YYYYMMDDTHHMMSSZ.
DATE_COMPACTE_RE = re.compile(r"^\d{8}T\d{6}Z$")


class TaskFiger(BaseModel):
    """Corps de POST /api/task/{uuid}/figer"""
    scheduled: str


@app.post("/api/task/{task_id}/figer")
@ecriture
def figer_task(task_id: str, corps: TaskFiger):
    """Fige une tache a l'instant ou son bloc propose est depose.

    Ecrit uniquement `+fixed` et `scheduled` en une seule commande, pour ne
    jamais effacer les autres tags (contrairement a PUT /modify).
    """
    if not _est_uuid_canonique(task_id):
        raise HTTPException(status_code=400, detail="Identifiant de tâche invalide")

    if not DATE_COMPACTE_RE.fullmatch(corps.scheduled):
        raise HTTPException(status_code=400, detail="Date de début invalide : format attendu AAAAMMJJTHHMMSSZ")

    if any(agendas.est_verrouillee(t) for t in _exporter(task_id)):
        raise HTTPException(status_code=409, detail=agendas.message_verrou(["la date"]))

    result = run_task_command(f'task {task_id} modify +fixed scheduled:{corps.scheduled}')

    if not result.success:
        raise HTTPException(status_code=400, detail=result.stderr)

    task = None
    export_result = run_task_command(f'task {task_id} export')
    if export_result.success and export_result.stdout.strip():
        try:
            exporte = json.loads(export_result.stdout)
            if exporte:
                task = exporte[0]
        except json.JSONDecodeError as e:
            print(f"Error parsing task data: {e}")

    return ResponseModel(success=True, task=task)


class TaskDepends(BaseModel):
    """Corps de POST /api/task/{uuid}/depends"""
    ajouter: List[str] = []
    retirer: List[str] = []


@app.post("/api/task/{task_id:path}/depends")
@ecriture
def modify_depends(task_id: str, corps: TaskDepends):
    """Ajoute et/ou retire des dependances sur une tache, en une seule commande.

    {task_id} est la tache dependante (celle qui porte le champ depends).
    run_task_command utilise shell=True : tout identifiant (chemin ou corps)
    doit donc etre un uuid canonique avant toute construction de commande.
    """
    tous_identifiants = [task_id] + corps.ajouter + corps.retirer
    if not all(_est_uuid_canonique(i) for i in tous_identifiants):
        raise HTTPException(status_code=400, detail="Identifiant de tâche invalide")

    if not corps.ajouter and not corps.retirer:
        raise HTTPException(status_code=400, detail="Aucune dépendance à ajouter ou à retirer")

    if task_id in corps.ajouter:
        raise HTTPException(status_code=400, detail="Une tâche ne peut pas dépendre d'elle-même")

    termes = list(corps.ajouter) + [f"-{u}" for u in corps.retirer]
    valeur = ",".join(termes)

    result = run_task_command(f'task {task_id} modify depends:{valeur}')

    if not result.success:
        if "circular dependency" in result.stderr.lower():
            raise HTTPException(
                status_code=409,
                detail="Dépendance circulaire détectée : cette modification créerait un cycle de dépendances.",
            )
        raise HTTPException(status_code=400, detail=result.stderr)

    return ResponseModel(success=True, message=result.stdout)


class SousTacheSplit(BaseModel):
    description: str
    estTime: Optional[str] = None
    apparier_a: Optional[str] = None


class TaskSplit(BaseModel):
    """Corps de POST /api/task/{uuid}/split"""
    sous_taches: List[SousTacheSplit]
    sous_projet: Optional[str] = None


def _exporter(filtre):
    result = run_task_command(f'task {filtre} export')
    if not result.success or not result.stdout.strip():
        return []
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError:
        return []


@app.post("/api/task/{task_id}/split")
@ecriture
def split_task(task_id: str, corps: TaskSplit):
    """Decoupe une tache : elle devient un jalon (+milestone) qui depend de ses
    sous-taches (decoupage.py, contrat test_decoupage.py).

    Ordre : sous-taches d'abord (rien n'en depend encore), puis une seule
    commande sur le jalon. En cas d'echec, les sous-taches deja creees sont
    supprimees : les successeurs restent bloques a chaque instant.
    """
    if not _est_uuid_canonique(task_id):
        raise HTTPException(status_code=400, detail="Identifiant de tâche invalide")

    exporte = _exporter(task_id)
    if not exporte:
        raise HTTPException(status_code=404, detail="Tâche introuvable")
    tache = exporte[0]
    anciens_depends = decoupage.parse_depends(tache.get('depends'))

    sous_taches = [s.model_dump() for s in corps.sous_taches]
    predecesseurs = {}
    if any(s['apparier_a'] for s in sous_taches) and anciens_depends:
        valides = [u for u in anciens_depends if _est_uuid_canonique(u)]
        predecesseurs = {p['uuid']: p for p in _exporter(' '.join(valides))}

    projets = []
    if corps.sous_projet is not None:
        result = run_task_command('task _projects')
        projets = [p.strip() for p in result.stdout.splitlines() if p.strip()] if result.success else []

    try:
        plan = decoupage.preparer_decoupage(tache, sous_taches, corps.sous_projet, predecesseurs, projets)
    except decoupage.ErreurDecoupage as e:
        raise HTTPException(status_code=e.status, detail=e.message)

    crees = []

    def annuler(message):
        for u in crees:
            run_task_command(f'task rc.confirmation=off {u["uuid"]} delete')
        raise HTTPException(status_code=400, detail=message)

    for sous_tache in plan:
        result = run_task_command(decoupage.commande_ajout(sous_tache))
        if not result.success:
            annuler(result.stderr)
        derniere = _exporter('+LATEST')
        if not derniere or not _est_uuid_canonique(derniere[0].get('uuid', '')):
            annuler("Sous-tâche créée mais introuvable : découpage annulé.")
        creee = derniere[0]
        crees.append(repair_text_fields(creee, {
            'description': sous_tache['description'],
            'project': sous_tache['project'],
            'tags': sous_tache['tags'] or None,
        }) or creee)

    result = run_task_command(
        decoupage.commande_jalon(task_id, anciens_depends, [c['uuid'] for c in crees]))
    if not result.success:
        annuler(result.stderr)

    jalon = _exporter(task_id)
    return ResponseModel(success=True, task=jalon[0] if jalon else None, tasks=crees)


# --- Objectifs (objectifs.py, contrat test_goals_api.py) ------------------------

class Creneau(BaseModel):
    jour: str
    debut: str
    fin: str


class FicheObjectif(BaseModel):
    phrase: str
    nature: str
    cible: Optional[int] = None
    tolerance: Optional[int] = None
    debut: Optional[str] = None
    fin: Optional[str] = None
    projet: str
    creneaux: List[Creneau] = []
    # None : tags de la tache gardes ; liste : remplacent les tags (+goal garde).
    tags: Optional[List[str]] = None


def _horodatage_tw():
    return datetime.utcnow().strftime('%Y%m%dT%H%M%SZ')


def _importer_objectif(existante, corps):
    """Valide la fiche, ecrit la tache par UN `task import` (fichier UTF-8 : les
    accents survivent), puis la relit. 400 sans ecriture si la fiche est invalide."""
    fiche = corps.model_dump()
    erreurs = objectifs.valider_fiche(fiche)
    if erreurs:
        raise HTTPException(status_code=400, detail={"erreurs": erreurs})
    relue = _importer_tache(objectifs.tache_pour_import(existante, fiche, _horodatage_tw()))
    return {"success": True, "goal": objectifs.lire_fiche(relue)}


def _importer_tache(tache):
    """Un `task import` sur un fichier UTF-8 ; rend la tache relue. 502 si refuse."""
    _importer_taches([tache])
    relue = _exporter(tache["uuid"])
    return relue[0] if relue else tache


def _importer_taches(taches):
    """UN `task import` sur un fichier UTF-8. 502 si refuse."""
    chemin = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", encoding="utf-8", delete=False
        ) as handle:
            json.dump(taches, handle, ensure_ascii=False)
            chemin = handle.name
        resultat = run_task_command(f'task import "{chemin}"')
    finally:
        if chemin:
            try:
                os.unlink(chemin)
            except OSError:
                pass
    if not resultat.success:
        raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {resultat.stderr}")


@app.get("/api/goals")
def lister_objectifs(context: str = ""):
    """Objectifs en attente, avec statut et prochaine tache. Une fiche illisible
    est isolee dans `illisibles`. Un seul export des taches en attente sert aux
    objectifs (+goal) et aux candidates de la prochaine tache.

    `context` (accueil) : seuls les objectifs qui satisfont le filtre de lecture
    du contexte sont gardes. Ce filtre est une expression Taskwarrior arbitraire,
    confiee a un second export plutot que reinterpretee ici. Statut et prochaine
    tache restent calcules sur tout le sous-arbre. Contexte inconnu : ignore."""
    taches = _exporter_en_attente()
    context_expr = get_context_filters().get(context.strip(), "") if context.strip() else ""
    dans_contexte = None
    if context_expr:
        dans_contexte = {t.get("uuid") for t in _exporter_json(
            f'{SANS_HERITAGE} "({context_expr})" +goal status:pending export')}

    goals, illisibles = [], []
    for t in taches:
        if not objectifs.est_objectif(t):
            continue
        if dans_contexte is not None and t.get("uuid") not in dans_contexte:
            continue
        try:
            goals.append(objectifs.lire_fiche(t))
        except objectifs.ErreurFiche as e:
            illisibles.append({"uuid": t.get("uuid"), "phrase": t.get("description"),
                               "erreur": str(e)})
    _ajouter_statuts(goals, taches)
    maintenant = _horodatage_tw()
    for g in goals:
        g["prochaine"] = objectifs.prochaine_tache(g, taches, maintenant)
    return {"goals": goals, "illisibles": illisibles}


def _exporter_json(commande):
    """Liste de taches d'un `task ... export` ; 502 si l'appel echoue ou si la sortie est illisible."""
    return _lire_export(run_task_command(commande))


def _lire_export(result):
    if not result.success:
        raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {result.stderr}")
    try:
        return json.loads(result.stdout) if result.stdout.strip() else []
    except json.JSONDecodeError:
        raise HTTPException(status_code=502, detail="Export Taskwarrior illisible")


def _exporter_en_attente():
    """Les taches en attente, avec l'urgence que leur donne Taskwarrior."""
    taches, ouvertes = map(_lire_export, _deux_exports('status:pending'))
    urgences.heriter(taches, ouvertes)
    return taches


def _ajouter_statuts(goals, en_attente):
    """Pose `statut` sur chaque fiche (objectifs.statut_objectif), et `taches`
    sur les livrables (objectifs.taches_livrable, None sinon). Une seule
    commande pour toutes : les terminees depuis le plus ancien debut. `end.after`
    est strict (mesure, fork 3.5.0.6), d'ou la seconde retiree. Fiche invalide
    (posee a la main sans debut, par ex.) : statut nul, la liste survit."""
    calculables = [g for g in goals if not objectifs.valider_fiche(g)]
    debuts = [g["debut"] for g in calculables]
    terminees = []
    if debuts:
        depuis = (datetime.strptime(min(debuts), '%Y%m%dT%H%M%SZ')
                  - timedelta(seconds=1)).strftime('%Y%m%dT%H%M%SZ')
        result = run_task_command(f'task status:completed end.after:{depuis} export')
        if not result.success:
            raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {result.stderr}")
        try:
            terminees = json.loads(result.stdout) if result.stdout.strip() else []
        except json.JSONDecodeError:
            raise HTTPException(status_code=502, detail="Export Taskwarrior illisible")
    maintenant = _horodatage_tw()
    for g in goals:
        g["statut"] = (objectifs.statut_objectif(g, terminees, maintenant)
                       if g in calculables else None)
        g["taches"] = (objectifs.taches_livrable(g, terminees, en_attente)
                       if g["nature"] == "deliverable" and g in calculables else None)
        g["charge"] = (objectifs.charge_restante(g, en_attente)
                       if g["nature"] == "deliverable" else None)


@app.post("/api/goals")
@ecriture
def creer_objectif(corps: FicheObjectif):
    return _importer_objectif(None, corps)


@app.put("/api/goals/{goal_id}")
@ecriture
def modifier_objectif(goal_id: str, corps: FicheObjectif):
    if not _est_uuid_canonique(goal_id):
        raise HTTPException(status_code=400, detail="Identifiant d'objectif invalide")
    exporte = _exporter(goal_id)
    if not exporte or not objectifs.est_objectif(exporte[0]):
        raise HTTPException(status_code=404, detail="Objectif introuvable")
    return _importer_objectif(exporte[0], corps)


# --- Semaine type (semaine.py, contrat test_semaine.py) -------------------------

class FicheBloc(BaseModel):
    nom: str
    genre: str
    creneaux: List[Creneau] = []


def _importer_bloc(existante, corps):
    bloc = corps.model_dump()
    erreurs = semaine.valider_bloc(bloc)
    if erreurs:
        raise HTTPException(status_code=400, detail={"erreurs": erreurs})
    relue = _importer_tache(semaine.tache_pour_import(existante, bloc, _horodatage_tw()))
    return {"success": True, "bloc": semaine.lire_bloc(relue)}


def _bloc_existant(bloc_id):
    if not _est_uuid_canonique(bloc_id):
        raise HTTPException(status_code=400, detail="Identifiant de bloc invalide")
    exporte = _exporter(bloc_id)
    if not exporte or not semaine.est_bloc(exporte[0]):
        raise HTTPException(status_code=404, detail="Bloc introuvable")
    return exporte[0]


@app.get("/api/semaine")
def lire_semaine():
    """Blocs de la semaine type et fiches d'objectif (sans statut), en une commande."""
    donnees = semaine.lire_semaine(_exporter_json(f'task {semaine.FILTRE} export'))
    donnees["modele"] = [] if donnees["blocs"] else semaine.modele(
        PLANIFICATEUR_CONFIG or os.path.join(PLANIFICATEUR_RACINE, "config.json"))
    return donnees


@app.post("/api/blocs")
@ecriture
def creer_bloc(corps: FicheBloc):
    return _importer_bloc(None, corps)


@app.put("/api/blocs/{bloc_id}")
@ecriture
def modifier_bloc(bloc_id: str, corps: FicheBloc):
    return _importer_bloc(_bloc_existant(bloc_id), corps)


@app.delete("/api/blocs/{bloc_id}")
@ecriture
def supprimer_bloc(bloc_id: str):
    _bloc_existant(bloc_id)
    resultat = run_task_command(f'task rc.confirmation=off {bloc_id} delete')
    if not resultat.success:
        raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {resultat.stderr}")
    return {"success": True}


# ----- Vue d'ensemble -------------------------------------------------------

DUREE_ESSAI_MAX = 3650  # jours


def tags_qui():
    """Tags qui disent qui agit (docs/tags.md) ; aucun si la doc est illisible."""
    try:
        with open(CHEMIN_DOC_TAGS, encoding='utf-8') as f:
            return vue_ensemble.tags_qui_de_la_doc(f.read())
    except OSError:
        return ()


def _lire_essais(essais):
    """{uuid: jours} depuis des `uuid:jours` ; 400 si l'un d'eux est invalide."""
    lus = {}
    for essai in essais:
        uuid, _, jours = essai.partition(':')
        try:
            valeur = float(jours)
        except ValueError:
            valeur = -1
        if not _est_uuid_canonique(uuid) or not 0 <= valeur <= DUREE_ESSAI_MAX:
            raise HTTPException(status_code=400, detail="Essai invalide : attendu uuid:jours")
        lus[uuid] = valeur
    return lus


@app.get("/api/vue-ensemble")
def lire_vue_ensemble(projet: List[str] = Query([]), cible: str = "",
                      essai: List[str] = Query([]), context: str = ""):
    """Reste a faire, chemin critique, qui a la main, ce qui bloque. Lecture seule.

    Regles de calcul : vue_ensemble.py. Les projets et la cible ne passent pas par
    le shell : ils filtrent en Python. Le contexte filtre l'affichage, pas les
    dates (une dependance hors contexte retient quand meme). Inconnu : ignore."""
    essais = _lire_essais(essai)
    ouvertes = '"(status:pending or status:waiting)" export'
    taches = _exporter_json(f'{TASK_LECTURE} {ouvertes}')
    context_expr = get_context_filters().get(context.strip(), "") if context.strip() else ""
    visibles, filtre = None, ""
    if context_expr:
        filtre = f'"({context_expr})" '
        visibles = {t.get("uuid") for t in _exporter_json(f'{TASK_LECTURE} {filtre}{ouvertes}')}
    terminees = _exporter_json(f'{TASK_LECTURE} {filtre}status:completed export')
    return vue_ensemble.construire_vue(
        taches, terminees, datetime.now(timezone.utc), projets=[p for p in projet if p.strip()],
        cible=cible, essai=essais, visibles=visibles, tags_qui=tags_qui())


# ----- Revue hebdomadaire (revue.py, contrat test_revue.py) -----------------

def _revue_programmee(en_attente):
    """Vrai s'il existe deja une +review, en attente ou recurrente."""
    return (any("review" in (t.get("tags") or []) for t in en_attente)
            or bool(_exporter_json('task +review status:recurring export')))


@app.get("/api/revue")
def lire_revue():
    """Etat de la revue hebdomadaire. Lecture seule, hors contexte."""
    maintenant = datetime.now().astimezone()
    en_attente = _exporter_en_attente()
    # `end.after` est strict, d'ou la seconde retiree.
    depuis = (maintenant.astimezone(timezone.utc)
              - timedelta(days=revue.JOURS_FAITES, seconds=1)).strftime('%Y%m%dT%H%M%SZ')
    terminees = _exporter_json(f'task status:completed end.after:{depuis} export')
    return {**revue.etat(en_attente, terminees, maintenant),
            "programmee": _revue_programmee(en_attente)}


@app.post("/api/revue/clore")
@ecriture
def clore_revue():
    """Solde toutes les revues echues, si plus rien n'est en retard ni a trier."""
    etat = revue.etat(_exporter_json(f'{SANS_HERITAGE} status:pending export'), [],
                      datetime.now().astimezone())
    if not etat["revues"]:
        raise HTTPException(status_code=409, detail="Aucune revue à clore")
    if not etat["peut_clore"]:
        retard, tri = len(etat["en_retard"]), len(etat["a_trier"])
        restes = []
        if retard:
            restes.append(f"{retard} {'tâches' if retard > 1 else 'tâche'} en retard")
        if tri:
            restes.append(f"{tri} {'tâches' if tri > 1 else 'tâche'} à trier")
        raise HTTPException(status_code=409, detail=f"Il reste {' et '.join(restes)}")

    uuids = [t.get("uuid") or "" for t in etat["revues"]]
    if not all(_est_uuid_canonique(u) for u in uuids):
        raise HTTPException(status_code=502, detail="Export Taskwarrior illisible : uuid invalide")
    for uuid in uuids:
        resultat = run_task_command(f'task rc.confirmation=off {uuid} done')
        if not resultat.success:
            raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {resultat.stderr}")
    return {"closes": len(uuids)}


@app.post("/api/revue/programmer")
@ecriture
def programmer_revue():
    """Cree la revue recurrente du lundi, une seule fois."""
    if _revue_programmee(_exporter_json(f'{SANS_HERITAGE} status:pending export')):
        raise HTTPException(status_code=409, detail="La revue est déjà programmée")
    resultat = run_task_command('task add "Revue hebdo" +review recur:weekly due:monday')
    if not resultat.success:
        raise HTTPException(status_code=502, detail=f"Erreur Taskwarrior : {resultat.stderr}")
    return {"success": True}


# Catch-all route for static files (must be last)
@app.get("/{filename:path}")
async def read_static_files(filename: str):
    """Serve static files (CSS, JS, etc.) - catch-all route"""
    import os
    if not os.path.exists(filename):
        raise HTTPException(status_code=404, detail="File not found")
    try:
        if filename.endswith('.html'):
            return page_html(filename)
        # `no-cache` n'interdit pas le cache : il impose la revalidation. Avec
        # l'ETag deja emis par FileResponse, un fichier inchange coute un 304.
        # Sans cet en-tete, le navigateur applique un cache heuristique et peut
        # servir un JS perime pendant des heures -- apres un `git pull` sur le
        # telephone, l'interface resterait sur l'ancienne version.
        return FileResponse(filename, headers={"Cache-Control": "no-cache"})
    except (FileNotFoundError, RuntimeError):
        raise HTTPException(status_code=404, detail="File not found")


if __name__ == "__main__":
    import uvicorn
    with console.sans_quickedit():
        uvicorn.run(app, host=HOTE, port=PORT)