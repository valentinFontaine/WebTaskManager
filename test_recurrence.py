"""Occurrences récurrentes : la question de Taskwarrior ne doit jamais bloquer le serveur.

Incident du 2026-12-29 : supprimer une occurrence fait demander à `task` s'il faut aussi
toucher les autres. `rc.confirmation=off` n'y change rien. La commande attendait sans fin,
verrou d'écriture gardé, et le délai de 15 s n'arrêtait que cmd.exe, pas task.exe.

Contrat : `portee` vaut `occurrence` (défaut) ou `toutes`. Une date ne va jamais à toute la
série : Taskwarrior mettrait toutes les occurrences au même jour.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import main_fastapi

client = TestClient(main_fastapi.app)
RACINE = os.path.dirname(os.path.abspath(__file__))
avec_task = pytest.mark.skipif(shutil.which('task') is None, reason='binaire task absent')


@pytest.fixture
def base(tmp_path, monkeypatch):
    """Base jetable avec une série hebdomadaire ; rend une fonction qui lit les tâches."""
    donnees = tmp_path / 'data'
    donnees.mkdir()
    taskrc = tmp_path / 'taskrc'
    taskrc.write_text(f'data.location={donnees.as_posix()}\nverbose=nothing\n'
                      'uda.estTime.type=duration\n', encoding='utf-8')
    env = {k: v for k, v in os.environ.items() if k != 'TASKDATA'}
    env['TASKRC'] = taskrc.as_posix()
    monkeypatch.setattr(main_fastapi, '_TW_ENV', env)
    monkeypatch.setattr(main_fastapi, 'DEVELOPER_MODE', False)
    monkeypatch.setattr(main_fastapi, 'log_command', lambda c: None)

    def task(*args):
        return subprocess.run(['task', *args], env=env, capture_output=True, encoding='utf-8',
                              stdin=subprocess.DEVNULL, timeout=30).stdout
    assert task('_get', 'rc.data.location').strip() == donnees.as_posix()
    task('add', 'arroser', 'due:2026-12-01', 'recur:weekly', 'project:Maison')
    task('list')    # cree les occurrences

    def lire():
        taches = sorted(json.loads(task('export')), key=lambda t: t['due'])
        return ([t for t in taches if t.get('parent')],
                next(t for t in taches if not t.get('parent')))
    lire.env = env
    assert len(lire()[0]) >= 3
    return lire


@avec_task
class TestPortee:
    def test_supprimer_une_occurrence_garde_la_serie(self, base):
        cible, *_ = base()[0]
        assert client.delete(f"/api/task/{cible['uuid']}/delete").json()['success']
        occurrences, modele = base()
        assert [t['uuid'] for t in occurrences if t['status'] == 'deleted'] == [cible['uuid']]
        assert modele['status'] == 'recurring'

    def test_supprimer_toutes_arrete_la_recurrence(self, base):
        cible, *_ = base()[0]
        assert client.delete(f"/api/task/{cible['uuid']}/delete?portee=toutes").json()['success']
        occurrences, modele = base()
        assert {t['status'] for t in occurrences} == {'deleted'}
        assert modele['status'] == 'deleted'

    def test_modifier_une_occurrence_ne_touche_pas_les_autres(self, base):
        cible, *_ = base()[0]
        assert client.put(f"/api/task/{cible['uuid']}/modify",
                          json={'project': 'Jardin'}).json()['success']
        occurrences, modele = base()
        assert [t['uuid'] for t in occurrences if t['project'] == 'Jardin'] == [cible['uuid']]
        assert modele['project'] == 'Maison'

    def test_modifier_toutes_garde_les_dates_de_chacune(self, base):
        avant = {t['uuid']: t['due'] for t in base()[0]}
        cible = next(iter(avant))
        rep = client.put(f'/api/task/{cible}/modify', json={
            'project': 'Jardin', 'due': '20270202T100000Z', 'portee': 'toutes'}).json()
        assert rep['success'], rep
        occurrences, modele = base()
        assert {t['project'] for t in [*occurrences, modele]} == {'Jardin'}
        assert {t['uuid']: t['due'] for t in occurrences} == {**avant, cible: '20270202T100000Z'}

    def test_question_sans_reponse_vaut_non_et_ne_bloque_pas(self, base):
        """Entrée standard ouverte et muette, comme la console du serveur."""
        cible, *_ = base()[0]
        script = ("import main_fastapi as m; m.DEVELOPER_MODE=False; m.TASK_TIMEOUT=4; "
                  "m.log_command=lambda c: None; "
                  f"r=m.run_task_command('task rc.confirmation=off {cible['uuid']} modify project:X'); "
                  "print(r.success)")
        p = subprocess.Popen([sys.executable, '-c', script], cwd=RACINE, env=base.env,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding='utf-8')
        try:
            p.wait(timeout=20)
        except subprocess.TimeoutExpired:
            p.stdin.close()     # libere task, qui lit la fin de l'entree
            p.wait(timeout=20)
            pytest.fail('la commande attend une réponse')
        finally:
            sortie = p.stdout.read()
        assert sortie.strip().endswith('True')
        assert len([t for t in base()[0] if t['project'] == 'X']) == 1


def test_portee_inconnue_refusee():
    with patch('main_fastapi.run_task_command') as faux:
        assert client.delete('/api/task/1/delete?portee=tout').status_code == 422
        assert client.put('/api/task/1/modify',
                          json={'project': 'X', 'portee': 'tout'}).status_code == 422
    faux.assert_not_called()


def test_le_delai_arrete_aussi_le_petit_fils(tmp_path, monkeypatch):
    """shell=True : `task` est l'enfant de cmd.exe. Tuer cmd.exe seul laisse `task` tourner,
    et le serveur attend ses tubes."""
    marque, debut = tmp_path / 'fini', tmp_path / 'debut'
    corps = tmp_path / 'lent.py'
    corps.write_text("import pathlib, time\n"
                     f"pathlib.Path({str(debut)!r}).touch()\n"
                     "time.sleep(7)\n"
                     f"pathlib.Path({str(marque)!r}).touch()\n", encoding='utf-8')
    if os.name == 'nt':
        (tmp_path / 'task.cmd').write_text(f'@"{sys.executable}" "{corps}"\n')
    else:
        faux = tmp_path / 'task'
        faux.write_text(f'#!/bin/sh\n"{sys.executable}" "{corps}"\n')
        faux.chmod(0o755)
    env = {**os.environ, 'PATH': f"{tmp_path}{os.pathsep}{os.environ['PATH']}"}
    monkeypatch.setattr(main_fastapi, '_TW_ENV', env)
    monkeypatch.setattr(main_fastapi, 'DEVELOPER_MODE', False)
    monkeypatch.setattr(main_fastapi, 'TASK_TIMEOUT', 2)
    monkeypatch.setattr(main_fastapi, 'log_command', lambda c: None)

    t0 = time.monotonic()
    r = main_fastapi.run_task_command('task export')
    duree = time.monotonic() - t0
    assert debut.exists(), "le faux task n'a pas tourné"
    assert not r.success and '2 s' in r.stderr
    assert duree < 6
    time.sleep(max(0, 8.5 - duree))
    assert not marque.exists(), 'task a survécu au délai'
