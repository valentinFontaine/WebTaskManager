#!/usr/bin/env python3
"""
Contrat des routes Objectifs (docs/objectifs.md, objectifs.py).

- GET  /api/goals         : objectifs en attente : UN export des `status:pending`, plus
  celui du graphe dont depend leur urgence (test_serveur_reactif.py),
  dont on garde les `+goal` ; le reste sert a la prochaine tache.
  Une annotation illisible ne fait pas tomber la liste : la tache part dans
  `illisibles` avec son erreur. Chaque objectif porte `statut`, calcule par
  `objectifs.statut_objectif` sur les taches terminees depuis le plus ancien debut
  (UNE commande `task status:completed end.after:<debut - 1 s> export`, omise s'il
  n'y a que des livrables ; `end.after` est strict, mesure sur le fork 3.5.0.6).
  Et `prochaine` : `objectifs.prochaine_tache` sur ce meme export (None si aucune).
- POST /api/goals         : fiche invalide -> 400 {erreurs: [...]}, aucune ecriture ;
  sinon UNE commande `task import` sur un fichier UTF-8 (les accents passes en
  argument sont corrompus sous Windows, AGENTS.md section 5).
- PUT  /api/goals/{uuid}  : uuid invalide -> 400 ; tache absente ou sans +goal -> 404 ;
  sinon `task import` de la tache existante, champs etrangers a la fiche conserves.

Taskwarrior est entierement simule : aucune base n'est touchee.
"""

import json
import re
from unittest.mock import patch

from fastapi.testclient import TestClient

from main_fastapi import app
from fastapi_models import CommandResult
import urgences

client = TestClient(app)

EN_ATTENTE = "task rc.urgency.inherit=off status:pending export"
GRAPHE = f"task rc.urgency.inherit=off rc.gc=off {urgences.FILTRE_OUVERTES} export"

G = "99999999-9999-4999-8999-999999999999"
HORODATAGE = re.compile(r"^\d{8}T\d{6}Z$")


def ok(stdout=""):
    return CommandResult(success=True, stdout=stdout, stderr="", returncode=0)


def ko(stderr="erreur"):
    return CommandResult(success=False, stdout="", stderr=stderr, returncode=1)


def fiche(**champs):
    base = {
        "phrase": "Séances d'orientation : 8 sur le trimestre",
        "nature": "frequency",
        "cible": 8,
        "tolerance": 20,
        "debut": "20270101T000000Z",
        "fin": "20270331T000000Z",
        "projet": "Perso.Orientation",
        "creneaux": [{"jour": "sat", "debut": "13:00", "fin": "17:00"}],
    }
    base.update(champs)
    return base


def tache_objectif(**champs):
    base = {
        "id": 4, "uuid": G, "status": "pending", "urgency": 3.2,
        "description": "Grec : 15 min par jour",
        "project": "Perso.Grec", "tags": ["goal", "perso"],
        "entry": "20261201T080000Z",
        "scheduled": "20270101T000000Z", "due": "20270331T000000Z",
        "annotations": [
            {"entry": "20261201T080000Z", "description": "note libre"},
            {"entry": "20261201T080001Z",
             "description": "goal: nature=time target=1350min tolerance=25%"},
        ],
    }
    base.update(champs)
    return base


class FauxTaskwarrior:
    """Repond aux commandes ; garde le contenu des fichiers passes a `task import`."""

    def __init__(self, exports=None, echec_import=False):
        self.exports = exports or {}      # filtre -> liste de taches
        self.echec_import = echec_import
        self.commandes = []
        self.importes = []                 # contenu JSON de chaque import

    def __call__(self, cmd):
        self.commandes.append(cmd)
        m = re.fullmatch(r'task import "(.+)"', cmd)
        if m:
            with open(m.group(1), encoding="utf-8") as f:
                self.importes.append(json.load(f))
            return ko("import refuse") if self.echec_import else ok("Imported 1 task.")
        m = re.fullmatch(r"task (.+) export", cmd)
        if m:
            filtre = re.sub(r"rc\.\S+ ", "", m.group(1))
            # relecture apres import : ce qui vient d'etre importe l'emporte
            for lot in reversed(self.importes):
                for t in lot:
                    if t["uuid"] == filtre:
                        return ok(json.dumps([t]))
            return ok(json.dumps(self.exports.get(filtre, [])))
        return ok()


def ecritures(faux):
    return [c for c in faux.commandes if not c.endswith(" export")]


# --- GET ---------------------------------------------------------------------

class TestLister:
    def test_liste_les_objectifs_en_attente(self):
        faux = FauxTaskwarrior({"status:pending": [tache_objectif()]})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.get("/api/goals")
        assert r.status_code == 200, r.text
        assert sorted(faux.commandes[:2]) == sorted([EN_ATTENTE, GRAPHE])
        corps = r.json()
        assert corps["illisibles"] == []
        assert len(corps["goals"]) == 1
        g = corps["goals"][0]
        assert g["uuid"] == G
        assert g["phrase"] == "Grec : 15 min par jour"
        assert g["projet"] == "Perso.Grec"
        assert g["nature"] == "time"
        assert g["cible"] == 1350
        assert g["tolerance"] == 25
        assert g["debut"] == "20270101T000000Z"
        assert g["fin"] == "20270331T000000Z"

    def test_annotation_illisible_isolee(self):
        cassee = tache_objectif(uuid="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                                description="Cassé",
                                annotations=[{"entry": "20261201T080000Z",
                                              "description": "goal: nature=bidon"}])
        sans = tache_objectif(uuid="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                              description="Sans fiche", annotations=[])
        faux = FauxTaskwarrior({"status:pending": [tache_objectif(), cassee, sans]})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.get("/api/goals")
        assert r.status_code == 200, r.text
        corps = r.json()
        assert [g["uuid"] for g in corps["goals"]] == [G]
        illisibles = {i["uuid"]: i for i in corps["illisibles"]}
        assert set(illisibles) == {cassee["uuid"], sans["uuid"]}
        assert illisibles[cassee["uuid"]]["phrase"] == "Cassé"
        assert illisibles[cassee["uuid"]]["erreur"]

    def test_base_vide(self):
        faux = FauxTaskwarrior({"status:pending": []})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.get("/api/goals")
        assert r.status_code == 200
        assert r.json() == {"goals": [], "illisibles": []}

    def test_echec_taskwarrior(self):
        with patch("main_fastapi.run_task_command", return_value=ko("boom")):
            r = client.get("/api/goals")
        assert r.status_code == 502


# --- POST --------------------------------------------------------------------

class TestCreer:
    def test_un_seul_import_utf8(self):
        faux = FauxTaskwarrior()
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.post("/api/goals", json=fiche())
        assert r.status_code == 200, r.text
        assert len(ecritures(faux)) == 1
        assert ecritures(faux)[0].startswith("task import ")
        [lot] = faux.importes
        [t] = lot
        # accents intacts : passes par le fichier, jamais en argument
        assert t["description"] == "Séances d'orientation : 8 sur le trimestre"
        assert t["project"] == "Perso.Orientation"
        assert t["tags"] == ["goal"]
        assert t["scheduled"] == "20270101T000000Z"
        assert t["due"] == "20270331T000000Z"
        assert t["status"] == "pending"
        assert HORODATAGE.match(t["entry"])
        [a] = t["annotations"]
        assert a["description"] == (
            "goal: nature=frequency target=8 tolerance=20% slots=sat-13:00-17:00")
        assert HORODATAGE.match(a["entry"])

    def test_renvoie_la_fiche_relue(self):
        faux = FauxTaskwarrior()
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.post("/api/goals", json=fiche())
        corps = r.json()
        assert corps["success"] is True
        uuid = faux.importes[0][0]["uuid"]
        assert corps["goal"]["uuid"] == uuid
        assert corps["goal"]["cible"] == 8
        assert f"task {uuid} export" in faux.commandes

    def test_fiche_invalide_400_sans_ecriture(self):
        faux = FauxTaskwarrior()
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.post("/api/goals", json=fiche(tolerance=0, phrase="  "))
        assert r.status_code == 400
        erreurs = r.json()["detail"]["erreurs"]
        assert len(erreurs) == 2
        assert faux.commandes == []

    def test_livrable_sans_cible(self):
        faux = FauxTaskwarrior()
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.post("/api/goals", json=fiche(nature="deliverable", cible=None,
                                                     tolerance=None, creneaux=[]))
        assert r.status_code == 200, r.text
        assert faux.importes[0][0]["annotations"][0]["description"] == "goal: nature=deliverable"

    def test_echec_import_502(self):
        faux = FauxTaskwarrior(echec_import=True)
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.post("/api/goals", json=fiche())
        assert r.status_code == 502


# --- PUT ---------------------------------------------------------------------

class TestModifier:
    def test_conserve_les_champs_etrangers(self):
        faux = FauxTaskwarrior({G: [tache_objectif()]})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.put(f"/api/goals/{G}", json=fiche(
                phrase="Grec : 20 min par jour", nature="time", cible=1800,
                tolerance=25, projet="Perso.Grec", creneaux=[]))
        assert r.status_code == 200, r.text
        assert len(ecritures(faux)) == 1
        [[t]] = faux.importes
        assert t["uuid"] == G
        assert t["entry"] == "20261201T080000Z"
        assert t["tags"] == ["goal", "perso"]
        assert "id" not in t and "urgency" not in t
        assert t["description"] == "Grec : 20 min par jour"
        descriptions = [a["description"] for a in t["annotations"]]
        # la note libre reste, l'ancienne fiche est remplacee
        assert descriptions == ["note libre", "goal: nature=time target=1800min tolerance=25%"]
        assert r.json()["goal"]["cible"] == 1800

    def test_uuid_invalide_400(self):
        with patch("main_fastapi.run_task_command") as m:
            r = client.put("/api/goals/4", json=fiche())
        assert r.status_code == 400
        m.assert_not_called()

    def test_absente_404(self):
        faux = FauxTaskwarrior({G: []})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.put(f"/api/goals/{G}", json=fiche())
        assert r.status_code == 404
        assert ecritures(faux) == []

    def test_tache_sans_goal_404(self):
        faux = FauxTaskwarrior({G: [tache_objectif(tags=["perso"])]})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.put(f"/api/goals/{G}", json=fiche())
        assert r.status_code == 404
        assert ecritures(faux) == []

    def test_fiche_invalide_400_sans_ecriture(self):
        faux = FauxTaskwarrior({G: [tache_objectif()]})
        with patch("main_fastapi.run_task_command", side_effect=faux):
            r = client.put(f"/api/goals/{G}", json=fiche(debut="20270401T000000Z"))
        assert r.status_code == 400
        assert ecritures(faux) == []


# --- GET : statut de chaque objectif ------------------------------------------

MAINTENANT = "20270201T000000Z"
TERMINEES = "task status:completed end.after:20261231T235959Z export"


def terminee(uuid, end, **champs):
    base = {"uuid": uuid, "status": "completed", "description": "séance",
            "project": "Perso.Grec", "entry": "20261201T080000Z", "end": end,
            "estTime": "PT15M"}
    base.update(champs)
    return base


def frequence(**champs):
    base = tache_objectif(
        uuid="cccccccc-cccc-4ccc-8ccc-cccccccccccc", description="Orientation",
        project="Perso.Orientation", scheduled="20270104T230000Z",
        due="20270331T215959Z",
        annotations=[{"entry": "20261201T080000Z",
                      "description": "goal: nature=frequency target=8 tolerance=20%"}])
    base.update(champs)
    return base


def livrable(**champs):
    base = tache_objectif(
        uuid="dddddddd-dddd-4ddd-8ddd-dddddddddddd", description="SRMix US",
        project="SRMix.US",
        annotations=[{"entry": "20261201T080000Z", "description": "goal: nature=deliverable"}])
    base.update(champs)
    return base


class TestStatut:
    def lister(self, objectifs_, terminees=None, echec_terminees=False):
        faux = FauxTaskwarrior({"status:pending": objectifs_,
                                TERMINEES[len("task "):-len(" export")]: terminees or []})
        if echec_terminees:
            appel = faux

            def faux(cmd):
                return ko("boom") if cmd.startswith("task status:completed") else appel(cmd)
            faux.commandes = appel.commandes
        with patch("main_fastapi.run_task_command", side_effect=faux), \
                patch("main_fastapi._horodatage_tw", return_value=MAINTENANT):
            r = client.get("/api/goals")
        return r, faux.commandes

    def test_une_seule_commande_depuis_le_plus_ancien_debut(self):
        # Grec debute le 01/01 a 00:00 UTC, Orientation le 04/01 : on part du 01/01 - 1 s.
        r, commandes = self.lister([frequence(), tache_objectif()])
        assert r.status_code == 200, r.text
        assert sorted(commandes[:2]) == sorted([EN_ATTENTE, GRAPHE])
        assert commandes[2:] == [TERMINEES]

    def test_statut_calcule_sur_les_terminees(self):
        faites = [terminee("e%07d-eeee-4eee-8eee-eeeeeeeeeeee" % i, "20270110T080000Z")
                  for i in range(3)]
        r, _ = self.lister([tache_objectif()], faites)
        g = r.json()["goals"][0]
        attendu = {"statut": "en_retard", "realise": 45, "cible": 1350, "sans_duree": 0}
        assert {k: g["statut"][k] for k in attendu} == attendu
        assert 400 < g["statut"]["attendu"] < 500   # 31 jours sur 89 de 1350 min

    def test_tache_d_un_autre_projet_ignoree(self):
        r, _ = self.lister([tache_objectif()],
                           [terminee("ffffffff-ffff-4fff-8fff-ffffffffffff",
                                     "20270110T080000Z", project="Perso.Grecque")])
        assert r.json()["goals"][0]["statut"]["realise"] == 0

    def test_livrable_taches_terminees_et_restantes(self):
        # Constat pour la barre de l'accueil (2026-12-22), pas un statut. Terminees du
        # sous-arbre dans [debut, fin] ; restantes = en attente du sous-arbre, +goal exclue.
        l = livrable()
        reste = {"uuid": "abababab-abab-4bab-8bab-abababababab", "id": 7, "status": "pending",
                 "description": "Commander", "project": "SRMix.US.achats", "urgency": 1.0,
                 "entry": "20261201T080000Z"}
        ailleurs = dict(reste, uuid="cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd", project="SRMix.USA")
        faites = [terminee("e%07d-eeee-4eee-8eee-eeeeeeeeeeee" % i, "20270110T080000Z",
                           project="SRMix.US.prod") for i in range(2)]
        faites.append(terminee("ffffffff-ffff-4fff-8fff-ffffffffffff", "20270110T080000Z",
                               project="Perso"))
        r, commandes = self.lister([l, reste, ailleurs], faites)
        assert r.status_code == 200, r.text
        assert len(commandes) == 3, "un seul export des terminees, partage par les objectifs"
        g = r.json()["goals"][0]
        assert g["statut"]["statut"] == "non_calcule"
        assert g["taches"] == {"terminees": 2, "restantes": 1}

    def test_taches_nulles_hors_livrable(self):
        r, _ = self.lister([frequence()])
        assert r.json()["goals"][0]["taches"] is None

    def test_fiche_sans_debut_statut_nul(self):
        # Une fiche posee a la main (CLI) peut manquer de scheduled : la liste survit.
        r, _ = self.lister([tache_objectif(scheduled=None), frequence()])
        assert r.status_code == 200, r.text
        par_uuid = {g["uuid"]: g for g in r.json()["goals"]}
        assert par_uuid[G]["statut"] is None
        assert par_uuid[frequence()["uuid"]]["statut"]["statut"] == "en_retard"

    def test_echec_export_des_terminees_502(self):
        r, _ = self.lister([tache_objectif()], echec_terminees=True)
        assert r.status_code == 502


# --- GET : prochaine tache de chaque objectif ---------------------------------

class TestProchaine:
    def test_prochaine_tirée_du_meme_export(self):
        a_faire = {"uuid": "abababab-abab-4bab-8bab-abababababab", "id": 7,
                   "status": "pending", "description": "Réserver le gymnase",
                   "project": "Perso.Orientation.club", "urgency": 4.0,
                   "entry": "20261201T080000Z"}
        ailleurs = dict(a_faire, uuid="cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd",
                        project="Pro", urgency=12.0)
        faux = FauxTaskwarrior({"status:pending": [frequence(), a_faire, ailleurs],
                                TERMINEES[len("task "):-len(" export")]: []})
        with patch("main_fastapi.run_task_command", side_effect=faux), \
                patch("main_fastapi._horodatage_tw", return_value=MAINTENANT):
            r = client.get("/api/goals")
        assert r.status_code == 200, r.text
        assert [c for c in faux.commandes if "pending" in c] == [EN_ATTENTE]
        goals = r.json()["goals"]
        assert len(goals) == 1, "seules les taches +goal sont des objectifs"
        p = goals[0]["prochaine"]
        assert p["uuid"] == a_faire["uuid"]
        assert p["description"] == "Réserver le gymnase"
        assert p["id"] == 7

    def test_sans_candidate_prochaine_nulle(self):
        r, _ = TestStatut().lister([livrable()])
        assert r.json()["goals"][0]["prochaine"] is None


# --- GET : filtre de contexte (accueil, bascule de la barre nav) ---------------
#
# GET /api/goals?context=<nom> ne garde que les objectifs (et fiches illisibles)
# qui satisfont le filtre de lecture du contexte. Ce filtre est une expression
# Taskwarrior arbitraire (`+pro or +x`, `project:X`) : on ne la reinterprete pas
# en Python, on la confie a UNE commande `task "(<filtre>)" +goal status:pending export`.
# Statut et prochaine tache restent calcules sur tout le sous-arbre de l'objectif :
# une tache du projet sans le tag du contexte compte quand meme.
# Contexte vide ou inconnu : aucun filtre, aucune commande de plus (comme /api/tasks).

CTX = {"pro": "+pro", "perso": "+perso or project:Maison"}
PRO = "eeeeeeee-eeee-4eee-8eee-000000000001"


class TestContexte:
    def lister(self, url, dans_le_contexte):
        """`dans_le_contexte` : uuids que renvoie l'export filtre par le contexte."""
        pro = livrable(uuid=PRO, description="SRMix US", tags=["goal", "pro"])
        cassee = tache_objectif(uuid="ffffffff-ffff-4fff-8fff-ffffffffffff",
                                description="Cassé", tags=["goal", "pro"],
                                annotations=[{"entry": "20261201T080000Z",
                                              "description": "goal: nature=bidon"}])
        en_attente = [tache_objectif(), pro, cassee]
        commandes = []

        def faux(cmd):
            commandes.append(cmd)
            if cmd == EN_ATTENTE:
                return ok(json.dumps(en_attente))
            if cmd.startswith("task status:completed") or cmd == GRAPHE:
                return ok("[]")
            if cmd.endswith(" export") and "+goal" in cmd:
                return ok(json.dumps([t for t in en_attente
                                      if t["uuid"] in dans_le_contexte]))
            return ko("commande inattendue : " + cmd)

        with patch("main_fastapi.run_task_command", side_effect=faux), \
                patch("main_fastapi.get_context_filters", return_value=CTX), \
                patch("main_fastapi._horodatage_tw", return_value=MAINTENANT):
            r = client.get(url)
        return r, commandes

    def test_contexte_connu_filtre_les_objectifs(self):
        r, commandes = self.lister("/api/goals?context=pro", {PRO})
        assert r.status_code == 200, r.text
        assert [g["uuid"] for g in r.json()["goals"]] == [PRO]

    def test_filtre_confie_a_taskwarrior_entre_guillemets_et_parentheses(self):
        r, commandes = self.lister("/api/goals?context=perso", {G})
        assert r.status_code == 200, r.text
        filtrees = [c for c in commandes if "+goal" in c]
        assert len(filtrees) == 1, commandes
        assert '"(+perso or project:Maison)"' in filtrees[0]
        assert "status:pending" in filtrees[0]
        assert [g["uuid"] for g in r.json()["goals"]] == [G]

    def test_fiche_illisible_hors_contexte_masquee(self):
        r, _ = self.lister("/api/goals?context=perso", {G})
        assert r.json()["illisibles"] == []

    def test_fiche_illisible_dans_le_contexte_gardee(self):
        r, _ = self.lister("/api/goals?context=pro",
                           {PRO, "ffffffff-ffff-4fff-8fff-ffffffffffff"})
        assert [i["uuid"] for i in r.json()["illisibles"]] == [
            "ffffffff-ffff-4fff-8fff-ffffffffffff"]

    def test_sans_contexte_aucune_commande_de_plus(self):
        r, commandes = self.lister("/api/goals", set())
        assert r.status_code == 200, r.text
        assert not [c for c in commandes if "+goal" in c]
        assert len(r.json()["goals"]) == 2

    def test_contexte_inconnu_ignore(self):
        r, commandes = self.lister("/api/goals?context=bidon", set())
        assert r.status_code == 200, r.text
        assert not [c for c in commandes if "+goal" in c]
        assert len(r.json()["goals"]) == 2

    def test_prochaine_hors_du_tag_du_contexte(self):
        # La tache du projet ne porte pas +pro : elle reste la prochaine de l'objectif pro.
        a_faire = {"uuid": "abababab-abab-4bab-8bab-000000000001", "id": 9,
                   "status": "pending", "description": "Commander les pièces",
                   "project": "SRMix.US.achats", "urgency": 5.0, "tags": [],
                   "entry": "20261201T080000Z"}
        pro = livrable(uuid=PRO, description="SRMix US", tags=["goal", "pro"])

        def faux(cmd):
            if cmd == EN_ATTENTE:
                return ok(json.dumps([pro, a_faire]))
            if "+goal" in cmd:
                return ok(json.dumps([pro]))
            return ok("[]")

        with patch("main_fastapi.run_task_command", side_effect=faux), \
                patch("main_fastapi.get_context_filters", return_value=CTX), \
                patch("main_fastapi._horodatage_tw", return_value=MAINTENANT):
            r = client.get("/api/goals?context=pro")
        assert r.status_code == 200, r.text
        assert r.json()["goals"][0]["prochaine"]["uuid"] == a_faire["uuid"]

    def test_echec_de_l_export_filtre_502(self):
        def faux(cmd):
            if "+goal" in cmd:
                return ko("boom")
            return ok(json.dumps([tache_objectif()]) if "pending" in cmd else "[]")

        with patch("main_fastapi.run_task_command", side_effect=faux), \
                patch("main_fastapi.get_context_filters", return_value=CTX):
            r = client.get("/api/goals?context=pro")
        assert r.status_code == 502
