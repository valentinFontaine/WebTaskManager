#!/usr/bin/env python3
"""
Contrat de la semaine type (docs/objectifs.md, « Semaine type », semaine.py).

Un BLOC (Travail, Temps perso...) est une tache Taskwarrior +timeblock, endormie
jusqu'en 2099 pour n'apparaitre dans aucune liste : `description` = son nom, et une
seule annotation ASCII `block: kind=pro slots=mon-08:30-12:00,...`.
`wait` ne vaut PAS `someday` (9999) : le fork Windows 3.5.0.6 ne sait pas exporter cette
date (« '-1' is not a valid date ») et TOUT l'export tombe (mesure le 2026-12-25).

- GET    /api/semaine       : UNE commande ; {blocs, objectifs, illisibles, modele}.
  `modele` : blocs proposes depuis la grille du planificateur, seulement s'il n'y a
  encore aucun bloc ; [] si la grille est absente ou illisible.
- POST   /api/blocs         : 400 {erreurs} sans ecriture, sinon UN `task import`.
- PUT    /api/blocs/{uuid}  : 400 uuid, 404 absent ou sans +timeblock.
- DELETE /api/blocs/{uuid}  : idem ; ne supprime jamais autre chose qu'un bloc.
- GET /api/goals : `charge` d'un livrable = minutes estimees restantes du sous-arbre.

Taskwarrior est simule : aucune base n'est touchee.
"""

import json
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import main_fastapi
import objectifs
import semaine
import vue_ensemble
from main_fastapi import app
from test_goals_api import FauxTaskwarrior, ecritures, ko, ok, tache_objectif

client = TestClient(app)
B = "77777777-7777-4777-8777-777777777777"
LECTURE = '"((+goal status:pending) or (+timeblock status:waiting))"'


def tache_bloc(**champs):
    base = {
        "id": 9, "uuid": B, "status": "pending", "urgency": -1.4,
        "description": "Temps à moi", "tags": ["timeblock"],
        "entry": "20261225T080000Z", "wait": semaine.SOMMEIL,
        "annotations": [
            {"entry": "20261225T080000Z", "description": "note libre"},
            {"entry": "20261225T080001Z",
             "description": "block: kind=perso slots=mon-19:00-21:00"}],
    }
    base.update(champs)
    return base


def bloc(**champs):
    base = {"nom": "Travail à l'usine", "genre": "pro",
            "creneaux": [{"jour": "mon", "debut": "08:30", "fin": "12:00"}]}
    base.update(champs)
    return base


def appeler(methode, url, faux, **kw):
    with patch("main_fastapi.run_task_command", side_effect=faux):
        return client.request(methode, url, **kw)


@pytest.fixture(autouse=True)
def sans_planificateur(monkeypatch, tmp_path):
    monkeypatch.setattr(main_fastapi, "PLANIFICATEUR_CONFIG", str(tmp_path / "config.json"))
    return tmp_path / "config.json"


class TestAnnotation:
    def test_aller_retour(self):
        b = bloc(creneaux=[{"jour": "mon", "debut": "08:30", "fin": "12:00"},
                           {"jour": "sat", "debut": "09:00", "fin": "10:00"}])
        texte = semaine.ecrire_annotation(b)
        assert texte == "block: kind=pro slots=mon-08:30-12:00,sat-09:00-10:00"
        assert semaine.lire_annotation(texte) == {"genre": "pro", "creneaux": b["creneaux"]}

    def test_bloc_sans_creneau(self):
        assert semaine.lire_annotation("block: kind=perso") == {"genre": "perso", "creneaux": []}

    @pytest.mark.parametrize("texte", [
        "goal: kind=pro", "block: kind=vacances", "block: slots=mon-08:00-09:00",
        "block: kind=pro slots=lun-08:00-09:00", "block: kind=pro bidon=1",
        "block: kind=pro kind=perso", "block: kind"])
    def test_illisible(self, texte):
        with pytest.raises(objectifs.ErreurFiche):
            semaine.lire_annotation(texte)


def test_liste_des_taches_sans_les_blocs():
    """Endormi, un bloc sortirait sinon dans la liste « Waiting », avec les vraies taches."""
    vraie = {"uuid": B.replace("7", "2"), "description": "Vraie", "status": "pending"}
    d = appeler("GET", "/api/tasks?status=waiting", lambda c: ok(json.dumps([tache_bloc(), vraie]))).json()
    assert [t["description"] for t in d["tasks"]] == ["Vraie"]


class TestLire:
    def test_blocs_et_objectifs_en_une_commande(self):
        g = tache_objectif(annotations=[{"entry": "20261201T080001Z", "description":
            "goal: nature=time target=1350min tolerance=25% slots=tue-07:00-07:30"}])
        faux = FauxTaskwarrior({LECTURE: [g, tache_bloc()]})
        r = appeler("GET", "/api/semaine", faux)
        assert r.status_code == 200, r.text
        assert len(faux.commandes) == 1
        d = r.json()
        assert d["blocs"] == [{"uuid": B, "nom": "Temps à moi", "genre": "perso",
                               "creneaux": [{"jour": "mon", "debut": "19:00", "fin": "21:00"}]}]
        assert [o["phrase"] for o in d["objectifs"]] == ["Grec : 15 min par jour"]
        assert d["objectifs"][0]["creneaux"] == [{"jour": "tue", "debut": "07:00", "fin": "07:30"}]
        assert d["illisibles"] == [] and d["modele"] == []

    def test_une_annotation_illisible_n_emporte_pas_la_semaine(self):
        casse = tache_bloc(uuid=B.replace("7", "6"), description="Cassé",
                           annotations=[{"entry": "x", "description": "block: kind=bidon"}])
        d = appeler("GET", "/api/semaine", FauxTaskwarrior({LECTURE: [casse, tache_bloc()]})).json()
        assert len(d["blocs"]) == 1
        assert [i["nom"] for i in d["illisibles"]] == ["Cassé"]

    def test_blocs_du_plus_ancien_au_plus_recent(self):
        """Les couleurs suivent cet ordre : un bloc ajoute ne recolore pas les autres."""
        vieux = tache_bloc(uuid=B.replace("7", "9"), description="Vieux", entry="20261201T080000Z")
        neuf = tache_bloc(uuid=B.replace("7", "1"), description="Neuf", entry="20261224T080000Z")
        d = appeler("GET", "/api/semaine", FauxTaskwarrior({LECTURE: [neuf, vieux]})).json()
        assert [b["nom"] for b in d["blocs"]] == ["Vieux", "Neuf"]

    def test_echec_taskwarrior(self):
        assert appeler("GET", "/api/semaine", lambda c: ko()).status_code == 502

    def test_modele_depuis_la_grille_du_planificateur(self, sans_planificateur):
        sans_planificateur.write_text(json.dumps({"timeSlots": {
            "pro": {"Monday": ["08:30-12:00", "14:00-18:30"], "Sunday": []},
            "perso": {"Saturday": ["7:00-12:00"]},
            "sleep": {"Monday": ["00:00-7:30"]},
            "asso": {"Friday": ["19:30-20:30", "n'importe quoi"]}}}), encoding="utf-8")
        d = appeler("GET", "/api/semaine", FauxTaskwarrior()).json()
        assert d["modele"] == [
            {"nom": "Travail", "genre": "pro", "creneaux": [
                {"jour": "mon", "debut": "08:30", "fin": "12:00"},
                {"jour": "mon", "debut": "14:00", "fin": "18:30"}]},
            {"nom": "Temps perso", "genre": "perso", "creneaux": [
                {"jour": "sat", "debut": "07:00", "fin": "12:00"}]},
            {"nom": "Asso", "genre": "perso", "creneaux": [
                {"jour": "fri", "debut": "19:30", "fin": "20:30"}]}]
        # Des qu'un bloc existe, plus rien n'est propose.
        d = appeler("GET", "/api/semaine", FauxTaskwarrior({LECTURE: [tache_bloc()]})).json()
        assert d["modele"] == []

    @pytest.mark.parametrize("contenu", ["{", "[]", '{"timeSlots": []}', '{"timeSlots": {"pro": 3}}'])
    def test_grille_illisible_aucun_modele(self, sans_planificateur, contenu):
        sans_planificateur.write_text(contenu, encoding="utf-8")
        r = appeler("GET", "/api/semaine", FauxTaskwarrior())
        assert r.status_code == 200 and r.json()["modele"] == []


class TestEcrire:
    def test_creer(self):
        faux = FauxTaskwarrior()
        r = appeler("POST", "/api/blocs", faux, json=bloc())
        assert r.status_code == 200, r.text
        assert len(ecritures(faux)) == 1
        [t] = faux.importes[0]
        assert t["description"] == "Travail à l'usine"
        assert t["tags"] == ["timeblock"]
        assert t["wait"] == "20991231T000000Z"
        assert [a["description"] for a in t["annotations"]] == ["block: kind=pro slots=mon-08:30-12:00"]
        assert r.json()["bloc"] == dict(bloc(), uuid=t["uuid"])

    @pytest.mark.parametrize("champs", [
        {"nom": "  "}, {"genre": "vacances"},
        {"creneaux": [{"jour": "mon", "debut": "12:00", "fin": "09:00"}]},
        {"creneaux": [{"jour": "mon", "debut": "08:00", "fin": "10:00"},
                      {"jour": "mon", "debut": "09:00", "fin": "11:00"}]}])
    def test_invalide_rien_d_ecrit(self, champs):
        faux = FauxTaskwarrior()
        r = appeler("POST", "/api/blocs", faux, json=bloc(**champs))
        assert r.status_code == 400
        assert r.json()["detail"]["erreurs"]
        assert faux.commandes == []

    def test_modifier_garde_le_reste_de_la_tache(self):
        faux = FauxTaskwarrior({B: [tache_bloc(project="Vie")]})
        r = appeler("PUT", f"/api/blocs/{B}", faux, json=bloc())
        assert r.status_code == 200, r.text
        [t] = faux.importes[0]
        assert t["uuid"] == B and t["project"] == "Vie"
        assert "id" not in t and "urgency" not in t
        assert [a["description"] for a in t["annotations"]] == [
            "note libre", "block: kind=pro slots=mon-08:30-12:00"]

    def test_echec_import(self):
        r = appeler("POST", "/api/blocs", FauxTaskwarrior(echec_import=True), json=bloc())
        assert r.status_code == 502

    def test_supprimer(self):
        faux = FauxTaskwarrior({B: [tache_bloc()]})
        r = appeler("DELETE", f"/api/blocs/{B}", faux)
        assert r.status_code == 200, r.text
        assert ecritures(faux) == [f"task rc.confirmation=off {B} delete"]

    @pytest.mark.parametrize("methode", ["PUT", "DELETE"])
    def test_jamais_une_autre_tache(self, methode):
        faux = FauxTaskwarrior({B: [tache_bloc(tags=["goal"])]})
        kw = {"json": bloc()} if methode == "PUT" else {}
        assert appeler(methode, f"/api/blocs/{B}", faux, **kw).status_code == 404
        assert appeler(methode, "/api/blocs/3", faux, **kw).status_code == 400
        assert ecritures(faux) == []


class TestCharge:
    def test_minutes_restantes_d_un_livrable(self):
        f = {"projet": "SRMix.US"}

        def t(**c):
            return dict({"status": "pending", "project": "SRMix.US.achats", "tags": []}, **c)
        taches = [t(estTime="PT1H30M"), t(estTime="PT30M", project="SRMix.US"), t(),
                  t(estTime="PT5H", project="SRMix.USA"), t(estTime="PT5H", tags=["goal"]),
                  t(estTime="PT5H", status="completed")]
        assert objectifs.charge_restante(f, taches) == {"minutes": 120, "sans_duree": 1}

    def test_portee_par_l_api_sur_les_livrables_seulement(self):
        livrable = tache_objectif(project="SRMix.US", annotations=[
            {"entry": "20261201T080001Z", "description": "goal: nature=deliverable"}])
        reste = {"uuid": "abababab-abab-4bab-8bab-abababababab", "status": "pending",
                 "description": "Commander", "project": "SRMix.US.achats", "estTime": "PT2H"}
        faux = FauxTaskwarrior({"status:pending": [livrable, reste, tache_objectif(
            uuid="12121212-1212-4212-8212-121212121212")]})
        goals = appeler("GET", "/api/goals", faux).json()["goals"]
        assert [g["charge"] for g in goals] == [{"minutes": 120, "sans_duree": 0}, None]


def test_vue_ensemble_ignore_les_blocs():
    # Seul ecran qui lit aussi les taches endormies.
    from datetime import datetime, timezone
    maintenant = datetime(2026, 12, 25, tzinfo=timezone.utc)
    vide = vue_ensemble.construire_vue([], [], maintenant)
    avec = vue_ensemble.construire_vue([tache_bloc(status="waiting")], [], maintenant)
    assert avec == vide
