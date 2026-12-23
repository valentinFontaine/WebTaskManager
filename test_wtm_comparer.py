"""Contrat de `wtm comparer` : comparaison de deux exports Taskwarrior (lecture seule).

Sert a la migration vers taskchampion (etape 5) : avant, reperer ce qu'un pair
(Arch, telephone) a de plus que le PC ; apres, verifier qu'un pair parti d'une
base vide a bien recu exactement la base du PC.
"""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tools'))

import wtm


def tache(uuid, description='t', modified='20261201T100000Z', **autres):
    t = {'uuid': uuid, 'description': description, 'status': 'pending',
         'entry': '20261101T100000Z', 'modified': modified}
    t.update(autres)
    return t


def ecrire(tmp_path, nom, taches):
    chemin = tmp_path / nom
    chemin.write_text(json.dumps(taches, ensure_ascii=False), encoding='utf-8')
    return str(chemin)


def test_exports_identiques(tmp_path):
    taches = [tache('a'), tache('b')]
    res = wtm.comparer(ecrire(tmp_path, 'a.json', taches), ecrire(tmp_path, 'b.json', taches))
    assert res['identiques'] == 2
    assert res['seulement_a'] == [] and res['seulement_b'] == [] and res['differentes'] == []


def test_id_et_urgency_ne_comptent_pas(tmp_path):
    """id (numero d'affichage) et urgency (calculee) varient d'une base a l'autre."""
    a = [tache('a', id=1, urgency=3.2)]
    b = [tache('a', id=7, urgency=5.0)]
    res = wtm.comparer(ecrire(tmp_path, 'a.json', a), ecrire(tmp_path, 'b.json', b))
    assert res['identiques'] == 1 and res['differentes'] == []


def test_taches_presentes_d_un_seul_cote(tmp_path):
    a = [tache('a'), tache('seul-a', 'Écrire le rapport')]
    b = [tache('a'), tache('seul-b')]
    res = wtm.comparer(ecrire(tmp_path, 'a.json', a), ecrire(tmp_path, 'b.json', b))
    assert [t['uuid'] for t in res['seulement_a']] == ['seul-a']
    assert res['seulement_a'][0]['description'] == 'Écrire le rapport'
    assert [t['uuid'] for t in res['seulement_b']] == ['seul-b']


def test_difference_dit_les_champs_et_le_plus_recent(tmp_path):
    a = [tache('a', 'x', '20261201T100000Z', project='P1', tags=['t1'])]
    b = [tache('a', 'x', '20261205T100000Z', project='P2')]
    res = wtm.comparer(ecrire(tmp_path, 'a.json', a), ecrire(tmp_path, 'b.json', b))
    (d,) = res['differentes']
    assert d['uuid'] == 'a'
    assert d['champs'] == ['modified', 'project', 'tags']
    assert d['plus_recent'] == 'b'


def test_tags_dans_un_autre_ordre_ne_different_pas(tmp_path):
    a = [tache('a', tags=['x', 'y'])]
    b = [tache('a', tags=['y', 'x'])]
    res = wtm.comparer(ecrire(tmp_path, 'a.json', a), ecrire(tmp_path, 'b.json', b))
    assert res['identiques'] == 1


@pytest.mark.parametrize('encodage', ['utf-8-sig', 'utf-16'])
def test_export_redirige_par_powershell(tmp_path, encodage):
    """PowerShell 5.1 : `task export > f.json` ecrit un BOM UTF-8, ou de l'UTF-16."""
    texte = json.dumps([tache('a', 'Écrire')], ensure_ascii=False)
    ps = tmp_path / 'ps.json'
    ps.write_bytes(texte.encode(encodage))
    res = wtm.comparer(str(ps), ecrire(tmp_path, 'b.json', [tache('a', 'Écrire')]))
    assert res['identiques'] == 1


def test_export_illisible(tmp_path):
    mauvais = tmp_path / 'm.json'
    mauvais.write_text('pas du json', encoding='utf-8')
    with pytest.raises(wtm.WtmErreur):
        wtm.comparer(str(mauvais), ecrire(tmp_path, 'b.json', []))


def test_cli_rend_0_si_identiques_1_sinon(tmp_path, capsys):
    a = ecrire(tmp_path, 'a.json', [tache('a')])
    b = ecrire(tmp_path, 'b.json', [tache('a')])
    c = ecrire(tmp_path, 'c.json', [tache('a'), tache('b')])
    assert wtm.main(['comparer', a, b]) == 0
    assert wtm.main(['comparer', a, c]) == 1
    sortie = capsys.readouterr().out
    assert 'seulement dans' in sortie
