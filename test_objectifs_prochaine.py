#!/usr/bin/env python3
"""
Contrat de la prochaine tache d'un objectif (docs/objectifs.md, « Accueil »).

    objectifs.prochaine_tache(fiche, taches, maintenant) -> dict | None

`taches` est un export Taskwarrior des taches en attente (toutes, pas seulement
celles du projet), `maintenant` une date Taskwarrior UTC.

Candidates : taches `pending` du sous-arbre du projet (racine ou racine.*),
hors la tache `+goal`, hors taches en sommeil (`wait` > maintenant), hors taches
bloquees (une de leurs `depends` est encore en attente dans `taches`).

Choix (decision du 2026-12-18 : « la tache scheduled sur le moment, sinon
l'urgence ; pas le solveur ») :
- s'il existe des candidates dont `scheduled` <= maintenant (posees en revue
  hebdo ; une date sans heure tombe a minuit, donc compte des le matin du jour
  prevu) : la plus anciennement planifiee -- ce qui a glisse passe d'abord --,
  a egalite la plus urgente ;
- sinon : la plus urgente (`urgency` Taskwarrior), planifiee plus tard ou non ;
- aucune candidate : None.

Retour : la tache entiere (l'accueil en fait une TaskCard, dont l'edition
effacerait les tags d'une tache partielle), avec au moins les cles "uuid", "id",
"description", "project", "scheduled", "due", "urgency" (absentes -> None).

Logique pure, sans Taskwarrior : objectifs.py.
"""

import objectifs

MAINTENANT = "20270201T090000Z"


def fiche(**surcharges):
    f = {"uuid": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "phrase": "SRMix US",
         "projet": "SRMix.US", "debut": "20270101T000000Z", "fin": "20270331T225959Z",
         "nature": "deliverable", "cible": None, "tolerance": None, "creneaux": []}
    f.update(surcharges)
    return f


def tache(uuid, urgency=1.0, project="SRMix.US", **autres):
    t = {"uuid": uuid, "id": int(uuid[0], 16) + 1, "status": "pending",
         "description": "tache " + uuid[0], "project": project, "urgency": urgency,
         "entry": "20261201T080000Z"}
    t.update(autres)
    return t


U = {c: (c * 8) + "-" + (c * 4) + "-4" + (c * 3) + "-8" + (c * 3) + "-" + (c * 12)
     for c in "123456789"}


def choisie(taches, **f):
    p = objectifs.prochaine_tache(fiche(**f), taches, MAINTENANT)
    return p and p["uuid"]


class TestSansPlanification:
    def test_la_plus_urgente_du_projet(self):
        assert choisie([tache(U["1"], 2.0), tache(U["2"], 5.0), tache(U["3"], 3.0)]) == U["2"]

    def test_sous_arbre_seulement(self):
        taches = [tache(U["1"], 1.0, project="SRMix.US.achats"),
                  tache(U["2"], 9.0, project="SRMix.USA"),
                  tache(U["3"], 9.0, project="SRMix.MRE.prod"),
                  tache(U["4"], 9.0, project=None)]
        assert choisie(taches) == U["1"]

    def test_la_tache_objectif_exclue(self):
        taches = [tache(U["1"], 9.0, tags=["goal"]), tache(U["2"], 1.0)]
        assert choisie(taches) == U["2"]

    def test_en_sommeil_exclue(self):
        taches = [tache(U["1"], 9.0, wait="20270210T000000Z"),
                  tache(U["2"], 1.0)]
        assert choisie(taches) == U["2"]

    def test_sommeil_echu_compte(self):
        taches = [tache(U["1"], 9.0, wait="20270130T000000Z"), tache(U["2"], 1.0)]
        assert choisie(taches) == U["1"]

    def test_bloquee_exclue(self):
        taches = [tache(U["1"], 9.0, depends=[U["2"]]), tache(U["2"], 1.0)]
        assert choisie(taches) == U["2"]

    def test_dependance_absente_ne_bloque_pas(self):
        # La dependance n'est plus en attente (terminee) : la tache est libre.
        assert choisie([tache(U["1"], 9.0, depends=[U["9"]])]) == U["1"]

    def test_terminee_ou_supprimee_ignoree(self):
        taches = [tache(U["1"], 9.0, status="completed"),
                  tache(U["2"], 9.0, status="deleted"), tache(U["3"], 1.0)]
        assert choisie(taches) == U["3"]

    def test_aucune_candidate(self):
        assert objectifs.prochaine_tache(fiche(), [tache(U["1"], project="Perso")],
                                         MAINTENANT) is None
        assert objectifs.prochaine_tache(fiche(), [], MAINTENANT) is None


class TestPlanifiee:
    def test_planifiee_echue_l_emporte_sur_l_urgence(self):
        taches = [tache(U["1"], 9.0), tache(U["2"], 1.0, scheduled="20270201T000000Z")]
        assert choisie(taches) == U["2"]

    def test_planifiee_plus_tard_ne_compte_pas(self):
        taches = [tache(U["1"], 2.0), tache(U["2"], 1.0, scheduled="20270201T090001Z")]
        assert choisie(taches) == U["1"]

    def test_la_plus_anciennement_planifiee(self):
        taches = [tache(U["1"], 9.0, scheduled="20270201T000000Z"),
                  tache(U["2"], 1.0, scheduled="20270125T000000Z")]
        assert choisie(taches) == U["2"]

    def test_egalite_de_planification_urgence(self):
        taches = [tache(U["1"], 2.0, scheduled="20270201T000000Z"),
                  tache(U["2"], 4.0, scheduled="20270201T000000Z")]
        assert choisie(taches) == U["2"]

    def test_planifiee_mais_bloquee_ignoree(self):
        taches = [tache(U["1"], 1.0, scheduled="20270201T000000Z", depends=[U["3"]]),
                  tache(U["2"], 2.0), tache(U["3"], 0.5, project="Autre")]
        assert choisie(taches) == U["2"]


def test_forme_du_retour():
    p = objectifs.prochaine_tache(
        fiche(), [tache(U["1"], 4.5, due="20270215T000000Z", tags=["pro"],
                        estTime="PT1H")], MAINTENANT)
    assert p == {"uuid": U["1"], "id": 2, "description": "tache 1",
                 "status": "pending", "entry": "20261201T080000Z",
                 "tags": ["pro"], "estTime": "PT1H",
                 "project": "SRMix.US", "scheduled": None,
                 "due": "20270215T000000Z", "urgency": 4.5}
