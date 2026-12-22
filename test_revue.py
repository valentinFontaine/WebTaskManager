#!/usr/bin/env python3
"""
Contrat de la revue hebdomadaire (docs/objectifs.md, « Revue hebdomadaire ») : revue.py et ses routes.

revue.etat(en_attente, terminees, maintenant), pur, `maintenant` datetime avec fuseau local :
- faites     : terminees dont `end` est dans les 7 derniers jours, la plus recente d'abord ;
- en_retard  : `scheduled` avant aujourd'hui, OU `due` avant aujourd'hui sans `scheduled` a partir
               d'aujourd'hui (replanifier suffit a en sortir) ; la plus ancienne date d'abord ;
- a_trier    : sans estTime (nul compris), hors +shopping ; la plus urgente d'abord ;
- semaine    : `scheduled` d'aujourd'hui a J+6 inclus, par date ;
- revues     : +review en attente dont `due` <= maintenant, la plus ancienne d'abord ;
- peut_clore : au moins une revue, rien en retard, rien a trier.
Partout sauf `revues` : hors +goal et +review. Partout sauf `faites` : hors sommeil (`wait` futur).
Les jours sont ceux du fuseau de `maintenant`. Les taches sont rendues entieres (TaskCard).

GET  /api/revue            : cet etat, plus `programmee` (une +review recurrente ou en attente existe). Lecture seule.
POST /api/revue/clore      : relit la base ; 409 si peut_clore est faux, sans rien ecrire ;
                             sinon `task rc.confirmation=off <uuid> done` pour chaque revue, la plus ancienne
                             d'abord, arret au premier echec (502). Rend {"closes": n}.
POST /api/revue/programmer : 409 si deja programmee ; sinon une tache +review recur:weekly due:monday.

Taskwarrior est simule : aucune base n'est touchee.
"""
import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient

import revue
from fastapi_models import CommandResult
from main_fastapi import app

client = TestClient(app)
PARIS = timezone(timedelta(hours=1))
MAINTENANT = datetime(2026, 12, 21, 10, 0, tzinfo=PARIS)  # lundi


def t(nom, **champs):
    return {"uuid": nom, "description": nom, "status": "pending", "urgency": 1, "estTime": "PT30M", **champs}


def noms(taches):
    return [x["uuid"] for x in taches]


def etat(en_attente=(), terminees=()):
    return revue.etat(list(en_attente), list(terminees), MAINTENANT)


class TestEtat:
    def test_vide(self):
        assert etat() == {"faites": [], "en_retard": [], "a_trier": [], "semaine": [],
                          "revues": [], "peut_clore": False}

    def test_faites_sept_derniers_jours(self):
        faites = [t("vieille", status="completed", end="20261214T085959Z"),
                  t("limite", status="completed", end="20261214T090000Z"),
                  t("recente", status="completed", end="20261220T100000Z"),
                  t("but", status="completed", end="20261220T100000Z", tags=["goal"]),
                  t("revue", status="completed", end="20261220T100000Z", tags=["review"])]
        assert noms(etat(terminees=faites)["faites"]) == ["recente", "limite"]

    def test_en_retard(self):
        r = etat([t("hier", scheduled="20261220T225959Z"),
                  t("minuit_local", scheduled="20261220T230000Z"),
                  t("due_passee", due="20261218T100000Z"),
                  t("due_replanifiee", due="20261218T100000Z", scheduled="20261223T090000Z"),
                  t("due_ce_matin", due="20261221T080000Z"),
                  t("dort", scheduled="20261201T090000Z", wait="20270101T000000Z"),
                  t("but", scheduled="20261201T090000Z", tags=["goal"]),
                  t("revue", due="20261213T230000Z", tags=["review"])])
        assert noms(r["en_retard"]) == ["due_passee", "hier"]

    def test_a_trier(self):
        r = etat([t("sans", estTime=None, urgency=2), t("nulle", estTime="PT0S", urgency=5), t("estimee"),
                  t("courses", estTime=None, tags=["shopping"]), t("but", estTime=None, tags=["goal"]),
                  t("revue", estTime=None, tags=["review"], due="20261220T230000Z"),
                  t("dort", estTime=None, wait="20270101T000000Z")])
        assert noms(r["a_trier"]) == ["nulle", "sans"]

    def test_semaine_a_venir(self):
        r = etat([t("j7", scheduled="20261227T230000Z"), t("j6", scheduled="20261227T220000Z"),
                  t("auj", scheduled="20261220T230000Z"), t("hier", scheduled="20261220T220000Z")])
        assert noms(r["semaine"]) == ["auj", "j6"]

    def test_revues_echues_et_cloture(self):
        ce_matin = t("ce_matin", tags=["review"], due="20261220T230000Z", estTime=None)
        sautee = t("sautee", tags=["review"], due="20261213T230000Z", estTime=None)
        future = t("future", tags=["review"], due="20261227T230000Z", estTime=None)
        r = etat([ce_matin, future, sautee])
        assert noms(r["revues"]) == ["sautee", "ce_matin"]
        assert r["peut_clore"] is True
        assert etat([ce_matin, t("x", estTime=None)])["peut_clore"] is False
        assert etat([ce_matin, t("x", scheduled="20261201T090000Z")])["peut_clore"] is False
        assert etat([future])["peut_clore"] is False


REV1 = "11111111-1111-4111-8111-111111111111"
REV2 = "22222222-2222-4222-8222-222222222222"


def simuler(en_attente=(), recurrentes=(), echec_done=None):
    commandes = []

    def run(cmd, *a, **k):
        commandes.append(cmd)
        if "export" in cmd:
            if "status:recurring" in cmd:
                lot = recurrentes
            elif "status:completed" in cmd:
                lot = []
            else:
                lot = en_attente
            return CommandResult(success=True, stdout=json.dumps(list(lot)), stderr="", returncode=0)
        rate = echec_done and echec_done in cmd
        return CommandResult(success=not rate, stdout="", stderr="boum" if rate else "", returncode=int(bool(rate)))

    return patch("main_fastapi.run_task_command", side_effect=run), commandes


def ecritures(commandes):
    return [c for c in commandes if "export" not in c]


def deux_revues():
    return [t(REV2, tags=["review"], due="20201213T230000Z"), t(REV1, tags=["review"], due="20201206T230000Z")]


class TestRoutes:
    def test_lecture_seule(self):
        p, cmds = simuler(deux_revues())
        with p:
            r = client.get("/api/revue")
        assert r.status_code == 200
        assert noms(r.json()["revues"]) == [REV1, REV2]
        assert r.json()["programmee"] is True
        assert cmds and not ecritures(cmds)

    def test_non_programmee_puis_recurrente(self):
        p, _ = simuler()
        with p:
            assert client.get("/api/revue").json()["programmee"] is False
        p, _ = simuler(recurrentes=[t("mere", status="recurring", tags=["review"])])
        with p:
            assert client.get("/api/revue").json()["programmee"] is True

    def test_clore_solde_toutes_les_revues(self):
        p, cmds = simuler(deux_revues())
        with p:
            r = client.post("/api/revue/clore")
        assert r.status_code == 200 and r.json()["closes"] == 2
        assert ecritures(cmds) == [f"task rc.confirmation=off {REV1} done", f"task rc.confirmation=off {REV2} done"]

    def test_clore_refusee_s_il_reste_du_retard_ou_du_tri(self):
        for reste in (t("x", scheduled="20201201T090000Z"), t("x", estTime=None)):
            p, cmds = simuler(deux_revues() + [reste])
            with p:
                r = client.post("/api/revue/clore")
            assert r.status_code == 409 and r.json()["detail"]
            assert not ecritures(cmds)

    def test_clore_sans_revue(self):
        p, cmds = simuler()
        with p:
            assert client.post("/api/revue/clore").status_code == 409
        assert not ecritures(cmds)

    def test_clore_s_arrete_au_premier_echec(self):
        p, cmds = simuler(deux_revues(), echec_done=REV1)
        with p:
            r = client.post("/api/revue/clore")
        assert r.status_code == 502 and "boum" in r.json()["detail"]
        assert len(ecritures(cmds)) == 1

    def test_programmer(self):
        p, cmds = simuler()
        with p:
            assert client.post("/api/revue/programmer").status_code == 200
        assert ecritures(cmds) == ['task add "Revue hebdo" +review recur:weekly due:monday']

    def test_programmer_une_seule_fois(self):
        for monde in ({"en_attente": deux_revues()},
                      {"recurrentes": [t("mere", status="recurring", tags=["review"])]}):
            p, cmds = simuler(**monde)
            with p:
                assert client.post("/api/revue/programmer").status_code == 409
            assert not ecritures(cmds)
