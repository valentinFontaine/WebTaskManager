"""
Contrat de `wtm synchro` et `wtm reprise` (etape 2 du chantier synchro-taskchampion).

`synchro` : le PC synchronise une base DESIGNEE EXPLICITEMENT avec le serveur
taskchampion du telephone. Le serveur n'ecoute que sur le localhost du telephone ;
le PC y accede par `adb forward tcp:P tcp:P`, P lu dans `sync.server.url` du taskrc.
Une base dont le taskrc ne donne que `sync.local.server_dir` se synchronise sans adb
(c'est ce qui permet les tests d'integration sans telephone).

`reprise` : un pair plus avance que le serveur (serveur restaure depuis une
sauvegarde) est bloque (« 410 Gone » en HTTP, « out of sync » en local). On le
reprend : export -> base mise de cote -> base neuve -> sync -> import -> sync.

Deux familles de tests, comme test_wtm.py : unitaires mockes, et integration
reelle sur des bases de tmp_path avec un serveur local en fichier.
"""

import json
import os
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), 'tools'))

import wtm

URL = 'http://localhost:10222'


class FauxTask:
    """Remplace `wtm.executer_task` : repond aux _get, a export, et a sync."""

    def __init__(self, url=URL, local='', base='C:/tmp/pair/data',
                 sync=(0, '', ''), taches=()):
        self.rc = {'rc.data.location': base, 'rc.sync.server.url': url,
                   'rc.sync.local.server_dir': local}
        self.sync = sync
        self.taches = list(taches)
        self.appels = []

    def __call__(self, taskrc, args, entree=None):
        self.appels.append(list(args))
        if args[0] == '_get':
            return 0, self.rc.get(args[1], '') + '\n', ''
        if args == ['export']:
            return 0, json.dumps(self.taches), ''
        if args == ['sync']:
            return self.sync
        return 0, '', ''


class FauxAdb:
    """Remplace `wtm.executer_adb` : `adb devices` rend `appareils`, le reste reussit."""

    def __init__(self, appareils='11e975f0\tdevice\n'):
        self.appareils = appareils
        self.appels = []

    def __call__(self, args):
        self.appels.append(list(args))
        if args == ['devices']:
            return 0, 'List of devices attached\n' + self.appareils + '\n', ''
        return 0, '', ''


@pytest.fixture
def faux(monkeypatch):
    def installer(task=None, adb=None, repond=True, telephone=False):
        task = task or FauxTask()
        adb = adb or FauxAdb()
        monkeypatch.setattr(wtm, 'executer_task', task)
        monkeypatch.setattr(wtm, 'executer_adb', adb)
        monkeypatch.setattr(wtm, 'serveur_repond', lambda url: repond)
        # Fige la detection : la suite tourne aussi sous Termux (deploy.sh).
        monkeypatch.setattr(wtm, 'sur_le_telephone', lambda: telephone)
        return task, adb
    return installer


def syncs(task):
    return [a for a in task.appels if a == ['sync']]


# --- synchro : chemin nominal ------------------------------------------------

def test_synchro_pose_le_forward_sur_le_port_du_taskrc_puis_synchronise(faux):
    task, adb = faux(task=FauxTask(url='http://localhost:10555'))
    res = wtm.synchro('pair/taskrc')
    assert ['forward', 'tcp:10555', 'tcp:10555'] in adb.appels
    assert len(syncs(task)) == 1
    assert res['telephone'] == '11e975f0'
    assert res['port'] == 10555


def test_synchro_accepte_127_0_0_1(faux):
    task, adb = faux(task=FauxTask(url='http://127.0.0.1:10222'))
    wtm.synchro('pair/taskrc')
    assert ['forward', 'tcp:10222', 'tcp:10222'] in adb.appels


def test_synchro_serveur_local_sans_adb(faux):
    task, adb = faux(task=FauxTask(url='', local='C:/tmp/srv'))
    res = wtm.synchro('pair/taskrc')
    assert adb.appels == []
    assert len(syncs(task)) == 1
    assert res['telephone'] is None


# --- synchro : refus, avant toute synchro ------------------------------------

def test_synchro_refuse_la_prod_sans_cible_prod(faux):
    task, adb = faux(task=FauxTask(base=wtm.BASE_PROD + '/data'))
    with pytest.raises(wtm.WtmErreur, match='prod'):
        wtm.synchro('prod/taskrc')
    assert syncs(task) == [] and adb.appels == []


def test_synchro_sans_serveur_configure(faux):
    task, _ = faux(task=FauxTask(url='', local=''))
    with pytest.raises(wtm.WtmErreur, match='sync.server.url'):
        wtm.synchro('pair/taskrc')
    assert syncs(task) == []


def test_synchro_refuse_un_serveur_distant(faux):
    task, adb = faux(task=FauxTask(url='http://192.168.1.20:10222'))
    with pytest.raises(wtm.WtmErreur, match='localhost'):
        wtm.synchro('pair/taskrc')
    assert syncs(task) == [] and adb.appels == []


@pytest.mark.parametrize('appareils, motif', [
    ('', 'aucun telephone'),
    ('11e975f0\tunauthorized\n', 'autoris'),
    ('11e975f0\toffline\n', 'aucun telephone'),
    ('11e975f0\tdevice\nemulator-5554\tdevice\n', 'plusieurs'),
])
def test_synchro_telephone_absent_ou_ambigu(faux, appareils, motif):
    task, adb = faux(adb=FauxAdb(appareils))
    with pytest.raises(wtm.WtmErreur, match=motif):
        wtm.synchro('pair/taskrc')
    assert syncs(task) == []
    assert not any(a[0] == 'forward' for a in adb.appels)


def test_synchro_serveur_injoignable(faux):
    task, _ = faux(repond=False)
    with pytest.raises(wtm.WtmErreur, match='injoignable'):
        wtm.synchro('pair/taskrc')
    assert syncs(task) == []


# --- synchro : echecs de `task sync` -----------------------------------------

@pytest.mark.parametrize('erreur', [
    'Failed to synchronize with server: HTTP 410 Gone',
    'Failed to synchronize with server: Local replica is out of sync with the server',
])
def test_synchro_pair_en_avance_oriente_vers_reprise(faux, erreur):
    faux(task=FauxTask(sync=(2, '', erreur)))
    with pytest.raises(wtm.WtmErreur, match='reprise'):
        wtm.synchro('pair/taskrc')


def test_synchro_autre_echec_rapporte_le_message(faux):
    faux(task=FauxTask(sync=(2, '', 'Failed: secret de chiffrement incorrect')))
    with pytest.raises(wtm.WtmErreur, match='secret de chiffrement incorrect'):
        wtm.synchro('pair/taskrc')


# --- reprise : refus ----------------------------------------------------------

def test_reprise_refuse_la_prod_sans_cible_prod(faux):
    task, adb = faux(task=FauxTask(base=wtm.BASE_PROD + '/data'))
    with pytest.raises(wtm.WtmErreur, match='prod'):
        wtm.reprise('prod/taskrc')
    assert syncs(task) == [] and adb.appels == []


def test_reprise_verifie_le_telephone_avant_de_toucher_a_la_base(faux, tmp_path):
    data = tmp_path / 'data'
    data.mkdir()
    (data / 'taskchampion.sqlite3').write_text('x')
    faux(task=FauxTask(base=str(data)), adb=FauxAdb(''))
    with pytest.raises(wtm.WtmErreur, match='aucun telephone'):
        wtm.reprise('pair/taskrc')
    assert sorted(os.listdir(tmp_path)) == ['data']


# --- synchro depuis le telephone lui-meme (etape 3) ------------------------------
# Sous Termux, le serveur ecoute sur le localhost de la machine : ni adb, ni forward.

def test_sur_le_telephone_reconnait_termux(monkeypatch):
    monkeypatch.setenv('PREFIX', '/data/data/com.termux/files/usr')
    assert wtm.sur_le_telephone() is True
    monkeypatch.delenv('PREFIX')
    assert wtm.sur_le_telephone() is False


def test_synchro_sur_le_telephone_sans_adb(faux):
    task, adb = faux(telephone=True)
    res = wtm.synchro('pair/taskrc')
    assert adb.appels == []
    assert len(syncs(task)) == 1
    assert res['telephone'] is None
    assert res['port'] == 10222


def test_synchro_sur_le_telephone_serveur_injoignable(faux):
    task, adb = faux(telephone=True, repond=False)
    with pytest.raises(wtm.WtmErreur, match='serveur-synchro.sh'):
        wtm.synchro('pair/taskrc')
    assert syncs(task) == [] and adb.appels == []


# --- etat_synchro : lecture seule, pour l'indicateur de l'interface (etape 3) ---
# Rend {'configure': bool, 'joignable': bool, 'detail': str}. Ne leve jamais,
# ne pose aucun forward, ne lance jamais `task sync`.

def _sans_ecriture(task, adb):
    assert syncs(task) == []
    assert not any(a[0] == 'forward' for a in adb.appels)


def test_etat_sans_serveur_configure(faux):
    task, adb = faux(task=FauxTask(url='', local=''))
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['configure'] is False and etat['joignable'] is False
    _sans_ecriture(task, adb)


def test_etat_serveur_local_en_fichier(faux):
    task, adb = faux(task=FauxTask(url='', local='C:/tmp/srv'))
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['configure'] is True and etat['joignable'] is True
    assert adb.appels == []
    _sans_ecriture(task, adb)


def test_etat_serveur_qui_repond(faux):
    task, adb = faux(repond=True)
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['configure'] is True and etat['joignable'] is True
    _sans_ecriture(task, adb)


def test_etat_telephone_branche_sans_forward(faux):
    # Le serveur ne repond pas encore (forward non pose), mais un telephone est la :
    # la synchro posera le forward, donc c'est joignable.
    task, adb = faux(repond=False)
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['joignable'] is True
    assert '11e975f0' in etat['detail']
    _sans_ecriture(task, adb)


@pytest.mark.parametrize('appareils', ['', '11e975f0\tunauthorized\n',
                                       '11e975f0\tdevice\nemulator-5554\tdevice\n'])
def test_etat_telephone_absent_ou_ambigu(faux, appareils):
    task, adb = faux(adb=FauxAdb(appareils), repond=False)
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['configure'] is True and etat['joignable'] is False
    assert etat['detail']
    _sans_ecriture(task, adb)


def test_etat_adb_introuvable_ne_leve_pas(faux, monkeypatch):
    faux(repond=False)
    def absent(args):
        raise wtm.WtmErreur('adb introuvable')
    monkeypatch.setattr(wtm, 'executer_adb', absent)
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['joignable'] is False and 'adb' in etat['detail']


def test_etat_sur_le_telephone_n_appelle_pas_adb(faux):
    task, adb = faux(telephone=True, repond=False)
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['joignable'] is False and adb.appels == []


def test_etat_taskrc_illisible_ne_leve_pas(faux, monkeypatch):
    faux()
    monkeypatch.setattr(wtm, 'executer_task', lambda taskrc, args, entree=None: (2, '', 'boum'))
    etat = wtm.etat_synchro('pair/taskrc')
    assert etat['configure'] is False and etat['joignable'] is False
    assert 'boum' in etat['detail']


# --- CLI ------------------------------------------------------------------------

def test_cli_synchro_rend_2_sur_refus(faux, capsys):
    faux(adb=FauxAdb(''))
    assert wtm.main(['synchro', '--taskrc', 'pair/taskrc']) == 2
    assert 'aucun telephone' in capsys.readouterr().err


def test_cli_synchro_et_reprise_existent(faux):
    faux()
    assert wtm.main(['synchro', '--taskrc', 'pair/taskrc']) == 0


# --- integration reelle : serveur local en fichier, bases jetables ---------------

TASK = shutil.which('task')


def _pair(racine, nom, serveur):
    d = racine / nom
    d.mkdir()
    rc = d / 'taskrc'
    rc.write_text(
        'data.location={}\nconfirmation=off\nverbose=nothing\n'
        'sync.local.server_dir={}\nsync.encryption_secret=essai\n'.format(
            (d / 'data').as_posix(), serveur.as_posix()), encoding='utf-8')
    return str(rc)


def _task(rc, *args):
    env = dict(os.environ, TASKRC=rc)
    env.pop('TASKDATA', None)
    return subprocess.run(['task', *args], env=env, capture_output=True,
                          text=True, encoding='utf-8')


def _descriptions(rc):
    return sorted(t['description'] for t in json.loads(_task(rc, 'export').stdout))


@pytest.mark.skipif(TASK is None, reason='binaire task absent')
class TestIntegration:

    def test_synchro_entre_deux_pairs(self, tmp_path, monkeypatch):
        monkeypatch.setattr(wtm, 'executer_adb', lambda args: pytest.fail('adb appele'))
        srv = tmp_path / 'srv'
        a, b = _pair(tmp_path, 'A', srv), _pair(tmp_path, 'B', srv)
        _task(a, 'add', 'un')
        wtm.synchro(a)
        wtm.synchro(b)
        assert _descriptions(b) == ['un']

    def test_reprise_d_un_pair_en_avance_sur_un_serveur_restaure(self, tmp_path, monkeypatch):
        monkeypatch.setattr(wtm, 'executer_adb', lambda args: pytest.fail('adb appele'))
        srv = tmp_path / 'srv'
        a, b = _pair(tmp_path, 'A', srv), _pair(tmp_path, 'B', srv)
        _task(a, 'add', 'un')
        wtm.synchro(a)
        wtm.synchro(b)
        shutil.copytree(srv, tmp_path / 'srv.sauvegarde')
        _task(a, 'add', 'deux')
        wtm.synchro(a)
        shutil.rmtree(srv)
        shutil.copytree(tmp_path / 'srv.sauvegarde', srv)   # serveur restaure, en retard
        _task(b, 'add', 'trois')                             # B, lui, n'est pas en avance
        wtm.synchro(b)
        # Sans modification locale en attente, A synchronise SANS ERREUR et diverge
        # en silence (constate le 2026-12-21) : c'est la modification locale qui fait
        # echouer `task sync`. Apres une restauration, tout pair ayant synchronise
        # depuis l'instantane doit donc etre repris, qu'il signale une erreur ou non.
        _task(a, 'add', 'quatre')

        with pytest.raises(wtm.WtmErreur, match='reprise'):
            wtm.synchro(a)

        res = wtm.reprise(a)

        assert _descriptions(a) == ['deux', 'quatre', 'trois', 'un']
        assert os.path.isdir(res['sauvegarde'])
        assert res['sauvegarde'] != os.path.join(str(tmp_path), 'A', 'data')
        wtm.synchro(a)                                       # plus bloque
        wtm.synchro(b)
        assert _descriptions(b) == ['deux', 'quatre', 'trois', 'un']   # sans doublon


@pytest.mark.skipif(os.name != 'nt', reason='relais .cmd propre a Windows')
def test_adb_relais_cmd_trouve_par_pathext(tmp_path, monkeypatch):
    """`adb` peut n'etre qu'un relais adb.cmd dans le PATH (pas d'adb.exe) :
    subprocess ne le trouve pas seul, wtm doit le resoudre."""
    (tmp_path / 'adb.cmd').write_text('@echo relais %*\r\n', encoding='ascii')
    monkeypatch.delenv('WTM_ADB', raising=False)
    monkeypatch.setenv('PATH', str(tmp_path) + os.pathsep + os.environ['PATH'])
    rc, sortie, _ = wtm.executer_adb(['devices'])
    assert rc == 0
    assert 'relais devices' in sortie
