"""
Wrapper de securite entre les agents et Taskwarrior.

Trois gestes : copier une base, l'auditer en lecture seule, appliquer un lot
valide (apres sauvegarde, sur une base inchangee depuis l'audit).

Toute commande `task` passe par `executer_task`, qui pose TASKRC et retire
TASKDATA herite (il l'emporterait sur le taskrc).

Deux gestes de planification en lecture seule : `planifier` lance le planificateur
sans jamais ecrire dans Taskwarrior, `faisabilite` dit si un projet tient une echeance.

Deux gestes de synchro avec le serveur taskchampion du telephone (via `adb forward`) :
`synchro` fait `task sync` sur une base designee ; `reprise` reprend un pair plus avance
que le serveur (export, base mise de cote, base neuve, sync, import, sync).
Sous Termux (`sur_le_telephone`), le serveur ecoute sur le localhost de la machine :
ni adb ni forward. `etat_synchro` renseigne l'interface, en lecture seule : il ne pose
aucun forward, ne lance jamais `sync` et ne leve jamais.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import urllib.parse
import uuid as _uuid
from datetime import date, datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import config  # noqa: E402
import decoupage  # noqa: E402
from config import BASE_PROD  # noqa: E402


class WtmErreur(Exception):
    """Erreur attendue : refus de securite ou echec d'une commande."""


def executer_task(taskrc, args, entree=None):
    """Lance `task` (liste d'arguments, sans shell) sur le taskrc donne."""
    env = dict(os.environ)
    env['TASKRC'] = taskrc
    env.pop('TASKDATA', None)
    # Entree jamais heritee : `task` attendrait une reponse que personne ne donnera (et,
    # sous le serveur MCP, lirait le flux du protocole). Fermee, il prend « non ».
    fini = subprocess.run(['task', *args], env=env, input=entree or '',
                          capture_output=True, text=True, encoding='utf-8',
                          shell=False)
    return fini.returncode, fini.stdout, fini.stderr


def _normaliser(chemin):
    """Chemin comparable : slashs, casse, sans separateur ni `/data` final."""
    c = chemin.strip().replace('\\', '/').lower().rstrip('/')
    if c.endswith('/data'):
        c = c[:-5].rstrip('/')
    return c


def base_effective(taskrc):
    """Dossier de donnees effectif du taskrc, tel que Taskwarrior le rapporte."""
    code, sortie, err = executer_task(taskrc, ['_get', 'rc.data.location'])
    if code != 0:
        raise WtmErreur('base effective illisible : ' + err.strip())
    return sortie.strip()


def _exporter(taskrc):
    code, sortie, err = executer_task(taskrc, ['export'])
    if code != 0:
        raise WtmErreur('export impossible : ' + err.strip())
    try:
        return json.loads(sortie) if sortie.strip() else []
    except ValueError as exc:
        raise WtmErreur('export illisible : {}'.format(exc))


def empreinte(taches):
    """Empreinte sha256 des couples uuid|modified, independante de l'ordre."""
    lignes = sorted('{}|{}'.format(t.get('uuid', ''), t.get('modified', ''))
                    for t in taches)
    return hashlib.sha256('\n'.join(lignes).encode('utf-8')).hexdigest()


def _deps(tache):
    d = tache.get('depends') or []
    if isinstance(d, str):
        d = d.split(',')
    return [x.strip() for x in d if x and x.strip()]


def _anomalie(code, tache, detail, correction=None):
    return {'code': code, 'uuid': tache['uuid'],
            'description': tache.get('description', ''),
            'detail': detail, 'correction': correction}


def anomalies(taches):
    """Anomalies des taches pending/waiting (dicts code/uuid/description/detail/correction)."""
    connus = {t['uuid'] for t in taches}
    sujets = [t for t in taches if t.get('status') in ('pending', 'waiting')]
    par_uuid = {t['uuid']: t for t in sujets}
    trouvees = []

    for t in sujets:
        for d in _deps(t):
            if d not in connus:
                trouvees.append(_anomalie(
                    'depends-inconnu', t, 'depend de {} absent'.format(d),
                    ['depends:-' + d]))

    # Cycles : parcours en profondeur sur les dependances entre sujets.
    etat = {}
    dans_cycle = set()

    def visiter(u, chemin):
        etat[u] = 1
        chemin.append(u)
        for d in _deps(par_uuid[u]):
            if d not in par_uuid:
                continue
            if etat.get(d) == 1:
                dans_cycle.update(chemin[chemin.index(d):])
            elif d not in etat:
                visiter(d, chemin)
        chemin.pop()
        etat[u] = 2

    for u in par_uuid:
        if u not in etat:
            visiter(u, [])
    for u in sorted(dans_cycle):
        trouvees.append(_anomalie('cycle', par_uuid[u], 'dans un cycle de dependances'))

    for t in sujets:
        if not t.get('estTime'):
            trouvees.append(_anomalie('sans-esttime', t, 'estTime absent'))
        if t.get('scheduled') and t.get('due') and t['scheduled'] > t['due']:
            trouvees.append(_anomalie(
                'scheduled-apres-due', t,
                'scheduled {} apres due {}'.format(t['scheduled'], t['due'])))
        if 'milestone' in (t.get('tags') or []) and not _deps(t):
            trouvees.append(_anomalie('jalon-sans-sous-tache', t,
                                      'jalon sans depends'))
    return trouvees


def _importer(taskrc, taches):
    """Importe des taches en passant par un fichier temporaire UTF-8."""
    if not taches:
        return
    fd, chemin = tempfile.mkstemp(suffix='.json')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(taches, f, ensure_ascii=False)
        code, _, err = executer_task(taskrc, ['import', chemin])
    finally:
        os.unlink(chemin)
    if code != 0:
        raise WtmErreur('import echoue : ' + err.strip())


def copier(source_taskrc, dest_dir):
    """Copie la base de `source_taskrc` dans `dest_dir` ; rend le taskrc de la copie."""
    if not source_taskrc:
        raise WtmErreur('source obligatoire')
    if not os.path.isfile(source_taskrc):
        raise WtmErreur('taskrc source introuvable : ' + source_taskrc)
    dest = os.path.abspath(dest_dir)
    if os.path.isdir(dest) and os.listdir(dest):
        raise WtmErreur('destination non vide : ' + dest)
    n_dest = _normaliser(dest)
    n_prod = _normaliser(BASE_PROD)
    if n_dest == n_prod or n_dest.startswith(n_prod + '/'):
        raise WtmErreur('destination sous la base de prod refusee')
    n_src = _normaliser(base_effective(source_taskrc))
    if n_dest == n_src or n_dest.startswith(n_src + '/'):
        raise WtmErreur('destination egale a la base de la source')

    taches = _exporter(source_taskrc)

    os.makedirs(os.path.join(dest, 'data'), exist_ok=True)
    with open(source_taskrc, encoding='utf-8') as f:
        lignes = [l for l in f.read().splitlines()
                  if not l.strip().startswith('data.location')]
    lignes.insert(0, 'data.location=' + os.path.join(dest, 'data').replace('\\', '/'))
    taskrc = os.path.join(dest, 'taskrc')
    with open(taskrc, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lignes) + '\n')

    _importer(taskrc, taches)
    if {t['uuid'] for t in _exporter(taskrc)} != {t['uuid'] for t in taches}:
        raise WtmErreur('la copie ne contient pas les memes taches que la source')
    return taskrc


def auditer(taskrc, sortie_dir):
    """Audit en lecture seule : ecrit sauvegarde.json, rapport.md et lot.json."""
    taches = _exporter(taskrc)
    trouvees = anomalies(taches)
    os.makedirs(sortie_dir, exist_ok=True)
    sauvegarde = os.path.join(sortie_dir, 'sauvegarde.json')
    with open(sauvegarde, 'w', encoding='utf-8') as f:
        json.dump(taches, f, ensure_ascii=False)

    def cellule(x):
        return str(x).replace('|', '/').replace('\n', ' ')

    lignes = ['# Rapport d\'audit', '',
              '| anomalie | uuid | description | correction proposee |',
              '|---|---|---|---|']
    for a in trouvees:
        corr = ' '.join(a['correction']) if a['correction'] else '(aucune)'
        lignes.append('| {} | {} | {} | {} |'.format(
            a['code'], a['uuid'], cellule(a['description']), cellule(corr)))
    rapport = os.path.join(sortie_dir, 'rapport.md')
    with open(rapport, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lignes) + '\n')

    lot = {'version': 1,
           'id': 'lot-' + empreinte(taches)[:12],
           'empreinte': empreinte(taches),
           'sauvegarde': sauvegarde,
           'operations': [{'op': 'modify', 'uuid': a['uuid'], 'args': a['correction']}
                          for a in trouvees if a['correction']]}
    chemin_lot = os.path.join(sortie_dir, 'lot.json')
    with open(chemin_lot, 'w', encoding='utf-8') as f:
        json.dump(lot, f, ensure_ascii=False, indent=2)
    return {'lot': chemin_lot, 'rapport': rapport, 'sauvegarde': sauvegarde,
            'anomalies': trouvees}


def esttime_iso(valeur):
    """`30min`, `1h`, `1.5h`, `1h30`, `1h+30min`, `PT1H30M` -> `PT1H30M`. ValueError sinon."""
    texte = str(valeur).strip()
    m = re.fullmatch(r'PT(?:(\d+)H)?(?:(\d+)M)?', texte.upper())
    if m and (m.group(1) or m.group(2)):
        minutes = int(m.group(1) or 0) * 60 + int(m.group(2) or 0)
    else:
        minutes = 0
        for terme in decoupage.normaliser_esttime(texte).split('+'):
            t = re.fullmatch(r'\s*(\d+(?:\.\d+)?)\s*(h|min|m)\s*', terme.lower())
            if not t:
                raise ValueError('estTime invalide : {}'.format(valeur))
            minutes += float(t.group(1)) * (60 if t.group(2) == 'h' else 1)
        if minutes != int(minutes):
            raise ValueError('estTime invalide : {}'.format(valeur))
        minutes = int(minutes)
    if minutes <= 0:
        raise ValueError('estTime invalide : {}'.format(valeur))
    h, mn = divmod(minutes, 60)
    return 'PT' + ('{}H'.format(h) if h else '') + ('{}M'.format(mn) if mn else '')


def _preparer_split(taches, op):
    """Valide un `split` sur l'etat `taches` ; rend (tache, anciens depends, plan).

    Memes regles que la route /api/task/{uuid}/split (decoupage.preparer_decoupage).
    """
    tache = next((t for t in taches if t.get('uuid') == op.get('uuid')), None)
    if tache is None:
        raise WtmErreur('split : tache introuvable : {}'.format(op.get('uuid')))
    anciens = decoupage.parse_depends(tache.get('depends'))
    predecesseurs = {t['uuid']: t for t in taches if t.get('uuid') in anciens}
    projets = sorted({t['project'] for t in taches if t.get('project')})
    try:
        plan = decoupage.preparer_decoupage(
            tache, op.get('sous_taches') or [], op.get('sous_projet'),
            predecesseurs, projets)
    except decoupage.ErreurDecoupage as exc:
        raise WtmErreur('split {} refuse : {}'.format(op.get('uuid'), exc.message))
    return tache, anciens, plan


def _split(taskrc, op):
    """Decoupe une tache : sous-taches importees (UTF-8), puis une seule commande
    sur le jalon. Si elle echoue, les sous-taches creees sont supprimees.
    Rend les uuid des sous-taches creees."""
    _, anciens, plan = _preparer_split(_exporter(taskrc), op)
    maintenant = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    crees = []
    for sous in plan:
        c = {'uuid': str(_uuid.uuid4()), 'status': 'pending',
             'entry': maintenant, 'description': sous['description'],
             'depends': sous['depends']}
        for cle in ('project', 'due'):
            if sous.get(cle):
                c[cle] = sous[cle]
        if sous.get('estTime'):
            # ISO comme `task add` : `import` stockerait le texte brut, illisible
            # par les filtres Taskwarrior et par le planificateur.
            try:
                c['estTime'] = esttime_iso(sous['estTime'])
            except ValueError as exc:
                raise WtmErreur('split {} refuse : {}'.format(op['uuid'], exc))
        if sous['tags']:
            c['tags'] = sous['tags']
        crees.append(c)
    _importer(taskrc, crees)
    nouveaux = [c['uuid'] for c in crees]
    termes = nouveaux + ['-' + u for u in anciens]
    code, _, err = executer_task(taskrc, [
        'rc.confirmation=off', op['uuid'], 'modify', '+milestone',
        'estTime:' + decoupage.ESTTIME_JALON, 'depends:' + ','.join(termes)])
    if code != 0:
        for u in nouveaux:
            executer_task(taskrc, ['rc.confirmation=off', u, 'delete'])
        raise WtmErreur('split echoue, sous-taches supprimees : ' + err.strip())
    return nouveaux


def appliquer(lot_path, taskrc, cible_prod=False):
    """Applique un lot apres controles ; s'arrete a la premiere erreur."""
    try:
        with open(lot_path, encoding='utf-8') as f:
            lot = json.load(f)
    except (OSError, ValueError) as exc:
        raise WtmErreur('lot illisible : {}'.format(exc))

    sauv = lot.get('sauvegarde')
    if not sauv or not os.path.isfile(sauv) or os.path.getsize(sauv) == 0:
        raise WtmErreur('sauvegarde absente ou vide : {}'.format(sauv))

    if _normaliser(base_effective(taskrc)) == _normaliser(BASE_PROD) and not cible_prod:
        raise WtmErreur('base de prod visee sans --cible-prod')

    if empreinte(_exporter(taskrc)) != lot.get('empreinte'):
        raise WtmErreur('la base a change depuis l\'audit (empreinte differente)')

    operations = lot.get('operations', [])
    for op in operations:
        if op.get('op') == 'modify':
            for a in [op.get('uuid', '')] + list(op.get('args', [])):
                if not str(a).isascii():
                    raise WtmErreur('argument non ASCII refuse : {!r}'.format(a))
    etat = None
    for op in operations:
        if op.get('op') == 'split':
            etat = etat if etat is not None else _exporter(taskrc)
            _preparer_split(etat, op)

    faites = 0
    for op in operations:
        if op.get('op') == 'modify':
            code, _, err = executer_task(
                taskrc, ['rc.confirmation=off', op['uuid'], 'modify', *op['args']])
        elif op.get('op') == 'import':
            try:
                _importer(taskrc, op.get('taches', []))
                code, err = 0, ''
            except WtmErreur as exc:
                code, err = 1, str(exc)
        elif op.get('op') == 'split':
            try:
                _split(taskrc, op)
                code, err = 0, ''
            except WtmErreur as exc:
                code, err = 1, str(exc)
        else:
            code, err = 1, 'operation inconnue : {!r}'.format(op.get('op'))
        if code != 0:
            raise WtmErreur('echec a l\'operation {} ({} reussies avant) : {}'.format(
                faites + 1, faites, err.strip()))
        faites += 1
    return {'appliquees': faites}


def executer_planif(taskrc, args):
    """Lance le planificateur (liste d'arguments, sans shell) sur le taskrc donne."""
    env = dict(os.environ)
    env['TASKRC'] = taskrc
    env.pop('TASKDATA', None)
    fini = subprocess.run([config.PLANIFICATEUR_PYTHON, *args], env=env,
                          cwd=config.PLANIFICATEUR_RACINE,
                          capture_output=True, text=True, encoding='utf-8',
                          shell=False)
    return fini.returncode, fini.stdout, fini.stderr


def lire_echeances():
    """Echeances par projet du planificateur ({} si le fichier est absent)."""
    chemin = (config.PLANIFICATEUR_ECHEANCES
              or os.path.join(config.PLANIFICATEUR_RACINE, 'echeances.json'))
    if not os.path.isfile(chemin):
        return {}
    try:
        with open(chemin, encoding='utf-8') as f:
            brut = json.load(f)
    except (OSError, ValueError) as exc:
        raise WtmErreur('echeances illisibles ({}) : {}'.format(chemin, exc))
    return {k: v for k, v in brut.items() if not k.startswith('_')}


def analyser_plan(plan, taches, projet=None, contextes=('pro', 'perso')):
    """Resume un plan.json sur le perimetre : retards, taches non placees, verdict."""
    def dans_perimetre(t):
        if t.get('status') != 'pending':
            return False
        if projet is None:
            return True
        p = t.get('project') or ''
        return p == projet or p.startswith(projet + '.')

    perimetre = [t for t in taches if dans_perimetre(t)]
    places = plan.get('taches', {})
    en_retard = [{'uuid': t['uuid'], 'description': t.get('description', ''),
                  'retard_minutes': places[t['uuid']].get('retard_minutes', 0)}
                 for t in perimetre
                 if t['uuid'] in plan.get('en_retard', []) and t['uuid'] in places]
    non_places = []
    for t in perimetre:
        if t['uuid'] in places:
            continue
        tags = t.get('tags') or []
        if 'external' in tags:
            raison = 'external'
        elif not t.get('estTime'):
            raison = 'sans-esttime'
        elif not any(c in tags for c in contextes):
            raison = 'sans-contexte'
        else:
            raison = 'ecartee'
        non_places.append({'uuid': t['uuid'], 'description': t.get('description', ''),
                           'raison': raison})
    fins = [places[t['uuid']]['fin'] for t in perimetre
            if t['uuid'] in places and places[t['uuid']].get('fin')]
    if en_retard:
        verdict = 'ne-tient-pas'
    elif (any(x['raison'] != 'external' for x in non_places)
          or plan.get('statut') != 'OPTIMAL'):
        verdict = 'indetermine'
    else:
        verdict = 'tient'
    return {'statut': plan.get('statut'), 'retard_total': plan.get('retard_total', 0),
            'en_retard': en_retard, 'non_places': non_places,
            'fin': max(fins) if fins else None, 'perimetre': len(perimetre),
            'verdict': verdict}


def executer_adb(args):
    """Lance `adb` (binaire surchargeable par WTM_ADB), sans shell."""
    binaire = os.environ.get('WTM_ADB') or 'adb'
    # shutil.which suit PATHEXT : il trouve un relais adb.cmd, que subprocess
    # (qui ne cherche que adb.exe) ne trouverait pas seul.
    chemin = shutil.which(binaire) or binaire
    try:
        fini = subprocess.run([chemin, *args], capture_output=True, text=True,
                              encoding='utf-8', shell=False)
    except FileNotFoundError:
        raise WtmErreur('adb introuvable ({}) : installer platform-tools ou poser WTM_ADB'
                        .format(binaire))
    return fini.returncode, fini.stdout, fini.stderr


def serveur_repond(url):
    """True si le serveur donne une reponse HTTP quelconque (meme 4xx)."""
    try:
        urllib.request.urlopen(url, timeout=3).close()
    except urllib.error.HTTPError:
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False
    return True


def _get_rc(taskrc, cle):
    code, sortie, err = executer_task(taskrc, ['_get', cle])
    if code != 0:
        raise WtmErreur('{} illisible : {}'.format(cle, err.strip()))
    return sortie.strip()


def sur_le_telephone():
    """True si le code tourne sous Termux (le serveur est alors sur le localhost)."""
    return 'com.termux' in os.environ.get('PREFIX', '')


def _preparer_synchro(taskrc, cible_prod):
    """Controles communs a synchro et reprise, avant toute ecriture.

    Rend (base, telephone, port) ; telephone et port valent None pour un
    serveur local en fichier (sans adb).
    """
    base = base_effective(taskrc)
    if _normaliser(base) == _normaliser(BASE_PROD) and not cible_prod:
        raise WtmErreur('base de prod visee sans --cible-prod')
    url = _get_rc(taskrc, 'rc.sync.server.url')
    local = _get_rc(taskrc, 'rc.sync.local.server_dir')
    if not url and not local:
        raise WtmErreur('aucun serveur configure : sync.server.url absent du taskrc')
    if not url:
        # task ne cree pas le dossier du serveur local : on le cree s'il a un parent.
        if not os.path.isdir(local) and os.path.isdir(os.path.dirname(local)):
            os.mkdir(local)
        return base, None, None

    analyse = urllib.parse.urlparse(url)
    if analyse.hostname not in ('localhost', '127.0.0.1'):
        raise WtmErreur('serveur {} refuse : seul localhost (via adb forward) est permis'
                        .format(url))
    try:
        port = analyse.port
    except ValueError:
        port = None
    if not port:
        raise WtmErreur('port absent de sync.server.url : ' + url)

    if sur_le_telephone():
        if not serveur_repond(url):
            raise WtmErreur('serveur injoignable sur {} : lancer '
                            '`serveur-synchro.sh status` pour le diagnostiquer'.format(url))
        return base, None, port

    code, sortie, err = executer_adb(['devices'])
    if code != 0:
        raise WtmErreur('adb devices en echec : ' + err.strip())
    etats = [l.split() for l in sortie.splitlines()[1:] if len(l.split()) >= 2]
    prets = [e[0] for e in etats if e[1] == 'device']
    if not prets:
        if any(e[1] == 'unauthorized' for e in etats):
            raise WtmErreur('telephone non autorise : accepter la cle USB sur le telephone')
        raise WtmErreur('aucun telephone en etat device (adb devices)')
    if len(prets) > 1:
        raise WtmErreur('plusieurs telephones branches : {}'.format(', '.join(prets)))
    code, _, err = executer_adb(['forward', 'tcp:{}'.format(port), 'tcp:{}'.format(port)])
    if code != 0:
        raise WtmErreur('adb forward en echec : ' + err.strip())
    if not serveur_repond(url):
        raise WtmErreur('serveur injoignable sur {} : verifier Termux:Boot ou '
                        '`serveur-synchro.sh status` sur le telephone'.format(url))
    return base, prets[0], port


def etat_synchro(taskrc):
    """Etat pour l'interface : {'configure', 'joignable', 'detail'}. Lecture seule."""
    try:
        url = _get_rc(taskrc, 'rc.sync.server.url')
        local = _get_rc(taskrc, 'rc.sync.local.server_dir')
    except WtmErreur as e:
        return {'configure': False, 'joignable': False, 'detail': str(e)}
    if not url and not local:
        return {'configure': False, 'joignable': False,
                'detail': 'aucun serveur configure : sync.server.url absent du taskrc'}
    if not url:
        return {'configure': True, 'joignable': True,
                'detail': 'serveur local en fichier : ' + local}
    if serveur_repond(url):
        return {'configure': True, 'joignable': True, 'detail': 'serveur joignable : ' + url}
    if sur_le_telephone():
        return {'configure': True, 'joignable': False,
                'detail': 'serveur injoignable sur {} : `serveur-synchro.sh status`'.format(url)}
    try:
        code, sortie, err = executer_adb(['devices'])
    except WtmErreur as e:
        return {'configure': True, 'joignable': False, 'detail': str(e)}
    if code != 0:
        return {'configure': True, 'joignable': False,
                'detail': 'adb devices en echec : ' + err.strip()}
    etats = [l.split() for l in sortie.splitlines()[1:] if len(l.split()) >= 2]
    prets = [e[0] for e in etats if e[1] == 'device']
    if len(prets) == 1:
        return {'configure': True, 'joignable': True, 'detail': 'telephone ' + prets[0]}
    if len(prets) > 1:
        detail = 'plusieurs telephones branches : ' + ', '.join(prets)
    elif any(e[1] == 'unauthorized' for e in etats):
        detail = 'telephone non autorise : accepter la cle USB sur le telephone'
    else:
        detail = 'aucun telephone en etat device (adb devices)'
    return {'configure': True, 'joignable': False, 'detail': detail}


def _task_sync(taskrc):
    code, sortie, err = executer_task(taskrc, ['sync'])
    if code != 0:
        texte = (sortie or '') + '\n' + (err or '')
        bas = texte.lower()
        if '410' in bas or 'gone' in bas or 'out of sync' in bas:
            raise WtmErreur('pair plus avance que le serveur : lancer `wtm reprise` ({})'
                            .format(texte.strip()))
        raise WtmErreur('task sync en echec : ' + (err.strip() or sortie.strip()))
    return sortie


def synchro(taskrc, cible_prod=False):
    """Synchronise la base designee avec le serveur taskchampion du telephone."""
    base, telephone, port = _preparer_synchro(taskrc, cible_prod)
    sortie = _task_sync(taskrc)
    return {'base': base, 'telephone': telephone, 'port': port, 'sortie': sortie}


def reprise(taskrc, cible_prod=False):
    """Reprend un pair plus avance que le serveur : export, base mise de cote,
    base neuve, sync, import, sync."""
    base, _, _ = _preparer_synchro(taskrc, cible_prod)
    taches = _exporter(taskrc)
    donnees = base.rstrip('/\\')
    sauvegarde = donnees + '.avant-reprise-' + datetime.now().strftime('%Y%m%d-%H%M%S')
    os.rename(donnees, sauvegarde)
    try:
        with open(os.path.join(sauvegarde, 'export-avant-reprise.json'), 'w',
                  encoding='utf-8') as f:
            json.dump(taches, f, ensure_ascii=False)
        os.makedirs(donnees)
        _task_sync(taskrc)
    except BaseException:
        shutil.rmtree(donnees, ignore_errors=True)
        os.rename(sauvegarde, donnees)
        raise
    _importer(taskrc, taches)
    _task_sync(taskrc)
    return {'sauvegarde': sauvegarde, 'importees': len(taches),
            'taches': len(_exporter(taskrc))}


def planifier(taskrc, sortie_dir, projet=None, echeance=None, cible_prod=False,
              horizon_jours=120):
    """Calcule un plan sans rien ecrire dans Taskwarrior ; rend l'analyse du plan."""
    if echeance and not projet:
        raise WtmErreur('echeance sans projet')
    if _normaliser(base_effective(taskrc)) == _normaliser(BASE_PROD) and not cible_prod:
        raise WtmErreur('base de prod visee sans --cible-prod')

    os.makedirs(sortie_dir, exist_ok=True)
    echeances = lire_echeances()
    horizon = horizon_jours
    if projet:
        echeances.pop(projet, None)
    if echeance:
        echeances[projet] = echeance
        try:
            reste = (date.fromisoformat(echeance) - date.today()).days
        except ValueError:
            raise WtmErreur('echeance illisible : ' + echeance)
        horizon = max(horizon_jours, reste + 14)
    fichier = os.path.join(sortie_dir, 'echeances.json')
    with open(fichier, 'w', encoding='utf-8') as f:
        json.dump(echeances, f, ensure_ascii=False, indent=2)
    chemin_plan = os.path.join(sortie_dir, 'plan.json')

    code, _, err = executer_planif(taskrc, [
        '-m', 'planif', '--sortie', chemin_plan, '--echeances', fichier,
        '--horizon', str(horizon), '--horizon-opportuniste', str(horizon)])
    if code != 0:
        raise WtmErreur('planificateur en echec : ' + err.strip())
    try:
        with open(chemin_plan, encoding='utf-8') as f:
            plan = json.load(f)
    except (OSError, ValueError) as exc:
        raise WtmErreur('plan illisible : {}'.format(exc))
    res = analyser_plan(plan, _exporter(taskrc), projet=projet)
    res['plan'] = chemin_plan
    res['echeances'] = fichier
    return res


def faisabilite(taskrc, sortie_dir, projet, echeance, cible_prod=False):
    """Un projet tient-il son echeance ? Deux calculs : au plus tot, puis avec le mur."""
    tot = planifier(taskrc, os.path.join(sortie_dir, 'au-plus-tot'), projet=projet,
                    cible_prod=cible_prod)
    avec = planifier(taskrc, os.path.join(sortie_dir, 'avec-echeance'), projet=projet,
                     echeance=echeance, cible_prod=cible_prod)
    marge = None
    if tot['fin']:
        try:
            limite = (datetime.combine(date.fromisoformat(echeance), datetime.min.time())
                      + timedelta(hours=23, minutes=59))
            marge = (limite - datetime.fromisoformat(tot['fin'])).total_seconds() / 86400
        except ValueError:
            raise WtmErreur('date illisible : ' + echeance)
    verdict = avec['verdict']
    if marge is not None and marge < 0:
        verdict = 'ne-tient-pas'
    return {'au_plus_tot': tot, 'avec_echeance': avec, 'marge_jours': marge,
            'verdict': verdict}


CHAMPS_CALCULES = ('id', 'urgency')


def _lire_export(chemin):
    # Un export redirige par PowerShell 5.1 porte un BOM UTF-8, ou est en UTF-16.
    try:
        with open(chemin, 'rb') as f:
            brut = f.read()
        encodage = 'utf-16' if brut[:2] in (b'\xff\xfe', b'\xfe\xff') else 'utf-8-sig'
        taches = json.loads(brut.decode(encodage))
    except (OSError, ValueError) as e:
        raise WtmErreur('export illisible ({}) : {}'.format(chemin, e))
    if not isinstance(taches, list):
        raise WtmErreur('export illisible ({}) : liste de taches attendue'.format(chemin))
    return {t['uuid']: t for t in taches}


def _normaliser_tache(t):
    n = {k: v for k, v in t.items() if k not in CHAMPS_CALCULES}
    for k in ('tags', 'depends'):
        if isinstance(n.get(k), list):
            n[k] = sorted(n[k])
    return n


def comparer(export_a, export_b):
    """Compare deux exports `task export` par uuid. Lecture seule.

    Ignore les champs calcules (id, urgency) et l'ordre des tags/depends.
    """
    a, b = _lire_export(export_a), _lire_export(export_b)
    resume = lambda t: {'uuid': t['uuid'], 'description': t.get('description', ''),
                        'status': t.get('status'), 'modified': t.get('modified')}
    differentes, identiques = [], 0
    for uuid in sorted(a.keys() & b.keys()):
        na, nb = _normaliser_tache(a[uuid]), _normaliser_tache(b[uuid])
        if na == nb:
            identiques += 1
            continue
        champs = sorted(k for k in na.keys() | nb.keys() if na.get(k) != nb.get(k))
        ma, mb = na.get('modified', ''), nb.get('modified', '')
        differentes.append({'uuid': uuid, 'description': na.get('description', ''),
                            'champs': champs, 'modified_a': ma, 'modified_b': mb,
                            'plus_recent': 'a' if ma > mb else 'b' if mb > ma else 'egal'})
    return {'identiques': identiques,
            'seulement_a': [resume(a[u]) for u in sorted(a.keys() - b.keys())],
            'seulement_b': [resume(b[u]) for u in sorted(b.keys() - a.keys())],
            'differentes': differentes}


def main(argv=None):
    """Point d'entree CLI ; rend 0, ou 2 sur WtmErreur (comparer : 1 si ecart)."""
    p = argparse.ArgumentParser(prog='wtm')
    sub = p.add_subparsers(dest='cmd', required=True)
    c = sub.add_parser('copie')
    c.add_argument('--source', required=True)
    c.add_argument('--dest', required=True)
    a = sub.add_parser('audit')
    a.add_argument('--taskrc', required=True)
    a.add_argument('--sortie', required=True)
    ap = sub.add_parser('appliquer')
    ap.add_argument('lot')
    ap.add_argument('--taskrc', required=True)
    ap.add_argument('--cible-prod', action='store_true')
    pl = sub.add_parser('planifier')
    pl.add_argument('--taskrc', required=True)
    pl.add_argument('--sortie', required=True)
    pl.add_argument('--projet')
    pl.add_argument('--echeance')
    pl.add_argument('--cible-prod', action='store_true')
    fa = sub.add_parser('faisabilite')
    fa.add_argument('--taskrc', required=True)
    fa.add_argument('--sortie', required=True)
    fa.add_argument('--projet', required=True)
    fa.add_argument('--echeance', required=True)
    fa.add_argument('--cible-prod', action='store_true')
    for nom in ('synchro', 'reprise'):
        sp = sub.add_parser(nom)
        sp.add_argument('--taskrc', required=True)
        sp.add_argument('--cible-prod', action='store_true')
    co = sub.add_parser('comparer')
    co.add_argument('export_a')
    co.add_argument('export_b')
    args = p.parse_args(argv)
    try:
        if args.cmd == 'comparer':
            res = comparer(args.export_a, args.export_b)
            print('{} identique(s), {} seulement dans A, {} seulement dans B, {} differente(s)'
                  .format(res['identiques'], len(res['seulement_a']), len(res['seulement_b']),
                          len(res['differentes'])))
            for cote, cle in (('A', 'seulement_a'), ('B', 'seulement_b')):
                for t in res[cle]:
                    print('  seulement dans {} : {} [{}] {}'.format(
                        cote, t['uuid'], t['status'], t['description']))
            for d in res['differentes']:
                print('  differente : {} {} ; champs {} ; plus recente : {}'.format(
                    d['uuid'], d['description'], ', '.join(d['champs']), d['plus_recent']))
            return 0 if not (res['seulement_a'] or res['seulement_b'] or res['differentes']) else 1
        if args.cmd == 'copie':
            print(copier(args.source, args.dest))
        elif args.cmd == 'audit':
            res = auditer(args.taskrc, args.sortie)
            print('{} anomalie(s) ; lot : {} ; rapport : {}'.format(
                len(res['anomalies']), res['lot'], res['rapport']))
        elif args.cmd == 'planifier':
            res = planifier(args.taskrc, args.sortie, projet=args.projet,
                            echeance=args.echeance, cible_prod=args.cible_prod)
            print(json.dumps(res, ensure_ascii=False, indent=2))
        elif args.cmd == 'faisabilite':
            res = faisabilite(args.taskrc, args.sortie, args.projet, args.echeance,
                              cible_prod=args.cible_prod)
            print(json.dumps(res, ensure_ascii=False, indent=2))
        elif args.cmd == 'synchro':
            res = synchro(args.taskrc, cible_prod=args.cible_prod)
            print('synchro ok : base {} ; telephone {} ; port {}'.format(
                res['base'], res['telephone'] or '(serveur local)', res['port'] or '-'))
        elif args.cmd == 'reprise':
            res = reprise(args.taskrc, cible_prod=args.cible_prod)
            print('reprise ok : {} tache(s) importee(s), {} en base ; ancienne base : {}'
                  .format(res['importees'], res['taches'], res['sauvegarde']))
        else:
            res = appliquer(args.lot, args.taskrc, cible_prod=args.cible_prod)
            print('{} operation(s) appliquee(s)'.format(res['appliquees']))
    except WtmErreur as exc:
        print('wtm : {}'.format(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
