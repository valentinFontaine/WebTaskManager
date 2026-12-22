#!/usr/bin/env python3
"""Contrat de `POST /api/sync` et `GET /api/sync/etat` (etape 3 du chantier
synchro-taskchampion).

Le backend synchronise **la base qu'il sert** avec le serveur taskchampion, par
`wtm.synchro` (tools/wtm.py) : c'est wtm qui pose le forward adb, sonde le serveur,
lance `task sync` et reconnait un pair en avance (410 -> « wtm reprise »).

- Taskrc vise : `TASKRC` de l'environnement du serveur, a defaut `~/.taskrc`.
- `TASKDATA` pose : refus sans rien lancer. wtm retire TASKDATA (il l'emporterait sur
  le taskrc) : on synchroniserait une autre base que celle servie.
- `cible_prod` vaut vrai seulement si le code tourne depuis DOSSIER_PROD (le verrou
  de demarrage garantit deja qu'on ne sert la prod que depuis la).
- Refus 409, sans appeler wtm : une synchro deja en cours, ou une validation de plan
  en cours (elle ecrit dans la base).
- Echec de wtm (WtmErreur) : 200, `success: false`, `error` = message de wtm, et
  `data.reprise` vrai quand le message oriente vers `wtm reprise`.
- Chaque tentative (reussie ou non) est memorisee dans `main_fastapi.SYNC_ETAT`
  (fichier JSON) : `GET /api/sync/etat` la rend dans `data.derniere`
  ({quand, succes, message}), avec `data.configure`, `data.joignable`, `data.detail`
  tires de `wtm.etat_synchro`.

Tout est mocke : aucun `task`, aucun adb.
"""
import os
import sys
import threading

import pytest

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), 'tools'))

from fastapi.testclient import TestClient

import main_fastapi
import plan_runner
import wtm
from main_fastapi import app

client = TestClient(app)


class FauxWtm:
    def __init__(self, erreur=None):
        self.erreur = erreur
        self.appels = []

    def synchro(self, taskrc, cible_prod=False):
        self.appels.append((taskrc, cible_prod))
        if self.erreur:
            raise wtm.WtmErreur(self.erreur)
        return {'base': 'X/data', 'telephone': '11e975f0', 'port': 10222,
                'sortie': 'Sync successful.'}


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setattr(main_fastapi, 'SYNC_ETAT', str(tmp_path / 'sync-etat.json'))
    monkeypatch.setenv('TASKRC', 'C:/bases/pair/taskrc')
    monkeypatch.delenv('TASKDATA', raising=False)
    monkeypatch.setattr(plan_runner, 'etat', lambda: {'statut': 'inactif'})
    monkeypatch.setattr(wtm, 'etat_synchro', lambda taskrc: {
        'configure': True, 'joignable': True, 'detail': 'telephone 11e975f0'})

    def installer(erreur=None):
        faux = FauxWtm(erreur)
        monkeypatch.setattr(wtm, 'synchro', faux.synchro)
        return faux
    return installer


def test_synchro_nominale_vise_le_taskrc_du_serveur(env):
    faux = env()
    r = client.post('/api/sync')
    assert r.status_code == 200
    corps = r.json()
    assert corps['success'] is True
    assert faux.appels == [('C:/bases/pair/taskrc', False)]


def test_sans_taskrc_vise_le_taskrc_par_defaut(env, monkeypatch):
    faux = env()
    monkeypatch.delenv('TASKRC')
    client.post('/api/sync')
    assert faux.appels[0][0] == os.path.expanduser('~/.taskrc')


def test_taskdata_pose_refuse_sans_rien_lancer(env, monkeypatch):
    faux = env()
    monkeypatch.setenv('TASKDATA', 'C:/ailleurs')
    r = client.post('/api/sync')
    assert r.json()['success'] is False
    assert 'TASKDATA' in r.json()['error']
    assert faux.appels == []


def test_cible_prod_seulement_depuis_le_dossier_de_prod(env, monkeypatch):
    faux = env()
    racine = os.path.dirname(os.path.abspath(main_fastapi.__file__))
    monkeypatch.setattr(main_fastapi, 'DOSSIER_PROD', racine)
    client.post('/api/sync')
    assert faux.appels == [('C:/bases/pair/taskrc', True)]


def test_echec_de_wtm_rend_le_message(env):
    env('telephone non autorise : accepter la cle USB sur le telephone')
    r = client.post('/api/sync')
    assert r.status_code == 200
    corps = r.json()
    assert corps['success'] is False
    assert 'non autorise' in corps['error']
    assert not (corps.get('data') or {}).get('reprise')


def test_pair_en_avance_signale_la_reprise(env):
    env('pair plus avance que le serveur : lancer `wtm reprise` (HTTP 410 Gone)')
    corps = client.post('/api/sync').json()
    assert corps['success'] is False
    assert corps['data']['reprise'] is True
    assert 'wtm reprise' in corps['error']


def test_refus_pendant_une_validation_de_plan(env, monkeypatch):
    faux = env()
    monkeypatch.setattr(plan_runner, 'etat', lambda: {'statut': 'validation'})
    r = client.post('/api/sync')
    assert r.status_code == 409
    assert faux.appels == []


def test_refus_si_une_synchro_est_deja_en_cours(env, monkeypatch):
    entree, sortie = threading.Event(), threading.Event()
    appels = []

    def lente(taskrc, cible_prod=False):
        appels.append(taskrc)
        entree.set()
        sortie.wait(5)
        return {'base': 'X', 'telephone': None, 'port': None, 'sortie': ''}

    env()
    monkeypatch.setattr(wtm, 'synchro', lente)
    premiere = {}
    t = threading.Thread(target=lambda: premiere.setdefault('r', client.post('/api/sync')))
    t.start()
    try:
        assert entree.wait(5), 'la premiere synchro n a jamais demarre'
        r = client.post('/api/sync')
        assert r.status_code == 409
    finally:
        sortie.set()
        t.join(5)
    assert premiere['r'].json()['success'] is True
    assert len(appels) == 1
    # Le verrou est relache : une nouvelle synchro passe.
    assert client.post('/api/sync').json()['success'] is True


def test_etat_avant_toute_synchro(env):
    env()
    corps = client.get('/api/sync/etat').json()
    assert corps['success'] is True
    d = corps['data']
    assert d['configure'] is True and d['joignable'] is True
    assert d['detail'] == 'telephone 11e975f0'
    assert d['derniere'] is None


def test_etat_rend_la_derniere_tentative(env):
    env()
    client.post('/api/sync')
    d = client.get('/api/sync/etat').json()['data']
    assert d['derniere']['succes'] is True
    assert d['derniere']['quand']

    env('task sync en echec : boum')
    client.post('/api/sync')
    d = client.get('/api/sync/etat').json()['data']
    assert d['derniere']['succes'] is False
    assert 'boum' in d['derniere']['message']


def test_etat_survit_a_un_redemarrage(env):
    # Memorise dans un fichier, pas seulement en memoire.
    env()
    client.post('/api/sync')
    assert os.path.exists(main_fastapi.SYNC_ETAT)


def test_etat_fichier_illisible_vaut_aucune_synchro(env):
    env()
    with open(main_fastapi.SYNC_ETAT, 'w', encoding='utf-8') as f:
        f.write('{pas du json')
    d = client.get('/api/sync/etat').json()['data']
    assert d['derniere'] is None


def test_etat_vise_le_meme_taskrc(env, monkeypatch):
    env()
    vus = []
    monkeypatch.setattr(wtm, 'etat_synchro', lambda taskrc: vus.append(taskrc) or {
        'configure': False, 'joignable': False, 'detail': 'aucun serveur'})
    d = client.get('/api/sync/etat').json()['data']
    assert vus == ['C:/bases/pair/taskrc']
    assert d['configure'] is False
