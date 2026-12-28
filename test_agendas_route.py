#!/usr/bin/env python3
"""Contrat de l'ecriture de l'agenda dans Taskwarrior et du verrou des reunions.

Passe : `POST /api/agendas` (manuelle), `main_fastapi.passe_automatique` (au
demarrage, toutes les heures) et avant « Calculer », les deux dernieres seulement si
WTM_AGENDA=1. Etat dans `main_fastapi.AGENDAS_ETAT`, lu par `GET /api/agendas/etat`.

- Outlook ferme ou illisible : message, rien d'ecrit, 200 `success: false`.
- UDA `agendaId` absente du taskrc : refus. Sans elle, Taskwarrior importe sans rien
  dire et le filtre ne retrouve rien (mesure du 2026-12-28).
- Rien a changer : aucune ecriture, donc un plan calcule reste valide.
- Calcul, validation ou synchro en cours : 409 a la main, tour passe en automatique ;
  reverifie APRES la lecture d'Outlook, qui dure plusieurs secondes.

Verrou : sur une tache portant `agendaId`, l'agenda possede date, duree, titre,
existence, +fixed et +meeting. L'import CSV n'a pas besoin de verrou : ses uuid
viennent d'un autre espace de noms. Les deux derniers tests utilisent le vrai `task` sur une
base de tmp_path ; Outlook est toujours remplace.
"""
import json
import os
import subprocess
import threading
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import agendas
import main_fastapi
import outlook
import plan_runner
from fastapi_models import CommandResult
from main_fastapi import app

client = TestClient(app)

UUID = "0f0f0f0f-1111-4222-8333-444444444444"
AUTRE = "0f0f0f0f-1111-4222-8333-555555555555"


def dans(jours, heure=9, minute=0):
    d = datetime.now(timezone.utc).replace(hour=heure, minute=minute, second=0, microsecond=0)
    return (d + timedelta(days=jours)).strftime("%Y%m%dT%H%M%SZ")


def evt(id="AB", jours=2, heure=9, sujet="Point été", **champs):
    return {"id": id, "recurrent": False, "origine": None, "sujet": sujet,
            "debut": dans(jours, heure), "fin": dans(jours, heure, 45),
            "journeeEntiere": False, "occupation": 2, "reponse": 3, "reunion": 3,
            "blocTw": False, **champs}


def lecture(*evenements):
    return {"debut": dans(-14), "fin": dans(180), "erreurs": 0,
            "evenements": list(evenements)}


REUNION = {"uuid": UUID, "id": 4, "status": "pending", "description": "Point été",
           "scheduled": "20270105T080000Z", "estTime": "PT45M", "entry": "20261228T080000Z",
           "tags": ["fixed", "meeting", "pro"], "agendaId": "outlook:AB"}
LIBRE = {k: v for k, v in REUNION.items() if k != "agendaId"}


def ok(sortie=""):
    return CommandResult(success=True, stdout=sortie, stderr="", returncode=0)


class FauxTask:
    """Rend `taches` a tout export, garde les commandes et le contenu des imports."""

    def __init__(self, taches=(), uda="string", refus_import=""):
        self.taches, self.uda, self.refus_import = list(taches), uda, refus_import
        self.commandes, self.imports = [], []

    def __call__(self, commande):
        self.commandes.append(commande)
        if "_get rc.uda.agendaId.type" in commande:
            return ok(self.uda + "\n")
        if "import" in commande:
            if self.refus_import:
                return CommandResult(success=False, stdout="", stderr=self.refus_import,
                                     returncode=2)
            with open(commande.split('"')[1], encoding="utf-8") as f:
                self.imports.append(json.load(f))
            return ok()
        return ok(json.dumps(self.taches)) if "export" in commande else ok()

    @property
    def ecritures(self):
        return [c for c in self.commandes if "export" not in c and "_get" not in c]


@pytest.fixture
def poste(monkeypatch, tmp_path):
    """Installe un faux `task` et un faux Outlook ; rend l'installateur."""
    monkeypatch.setattr(main_fastapi, "AGENDAS_ETAT", str(tmp_path / "etat.json"))
    monkeypatch.setattr(main_fastapi, "AGENDA_AUTO", False)
    monkeypatch.setattr(plan_runner, "etat", lambda: {"statut": "inactif"})

    def installer(*evenements, taches=(), lire=None, **options):
        faux = FauxTask(taches, **options)
        monkeypatch.setattr(main_fastapi, "run_task_command", faux)
        monkeypatch.setattr(outlook, "lire", lire or (lambda: lecture(*evenements)))
        return faux
    return installer


def etat():
    return client.get("/api/agendas/etat").json()["data"]


class TestPasse:
    def test_reunion_nouvelle_ecrite_en_un_import(self, poste):
        faux = poste(evt(), evt(id="CD", jours=3))
        r = client.post("/api/agendas")
        assert r.status_code == 200 and r.json()["success"] is True
        [importees] = faux.imports
        assert [t["description"] for t in importees] == ["Point été"] * 2
        assert len(faux.ecritures) == 1
        assert [c["genre"] for c in r.json()["data"]["changements"]] == ["ajoutee"] * 2

    def test_rien_a_changer_n_ecrit_rien(self, poste):
        faux = poste(evt(), taches=[dict(REUNION, scheduled=dans(2))])
        assert client.post("/api/agendas").json()["success"] is True
        assert faux.ecritures == []

    def test_outlook_ferme(self, poste):
        def ferme():
            raise outlook.OutlookFerme("Outlook est fermé.")
        faux = poste(lire=ferme)
        corps = client.post("/api/agendas").json()
        assert corps["success"] is False and "fermé" in corps["error"]
        assert faux.ecritures == []
        assert etat()["derniere"]["outlook_ferme"] is True

    def test_uda_absente(self, poste):
        faux = poste(evt(), uda="")
        corps = client.post("/api/agendas").json()
        assert corps["success"] is False and "agendaId" in corps["error"]
        assert faux.ecritures == []

    def test_import_refuse(self, poste):
        poste(evt(), refus_import="base verrouillee")
        corps = client.post("/api/agendas").json()
        assert corps["success"] is False and "base verrouillee" in corps["error"]
        assert etat()["changements"] == []

    @pytest.mark.parametrize("statut", ["en_cours", "validation"])
    def test_409_pendant_un_calcul(self, poste, monkeypatch, statut):
        faux = poste(evt())
        monkeypatch.setattr(plan_runner, "etat", lambda: {"statut": statut})
        assert client.post("/api/agendas").status_code == 409
        assert faux.commandes == []

    def test_calcul_lance_pendant_la_lecture(self, poste, monkeypatch):
        """Ecrire alors perimerait le plan en cours de calcul."""
        def lire():
            monkeypatch.setattr(plan_runner, "etat", lambda: {"statut": "en_cours"})
            return lecture(evt())
        faux = poste(lire=lire)
        assert client.post("/api/agendas").status_code == 409
        assert faux.ecritures == []

    def test_409_pendant_une_synchro(self, poste):
        faux = poste(evt())
        with main_fastapi._verrou_sync:
            assert client.post("/api/agendas").status_code == 409
        assert faux.ecritures == []

    def test_409_si_une_passe_est_en_cours(self, poste):
        faux = poste(evt())
        with main_fastapi._verrou_agendas:
            assert client.post("/api/agendas").status_code == 409
        assert faux.commandes == []
        assert client.post("/api/agendas").status_code == 200


class TestEtat:
    def test_avant_toute_passe(self, poste):
        poste()
        assert etat() == {"derniere": None, "derniere_reussie": None, "changements": [],
                          "signalements": [], "provisoires": [], "recalculer": False,
                          "automatique": False}

    def test_provisoires_de_la_derniere_lecture_reussie(self, poste):
        faux = poste(evt(occupation=1), evt(id="CD", jours=3))
        client.post("/api/agendas")
        [prov] = [t for t in faux.imports[0] if t["agendaId"] == "outlook:AB"]
        assert etat()["provisoires"] == [prov["uuid"]]

        def ferme():
            raise outlook.OutlookFerme("Outlook est fermé.")
        poste(lire=ferme)
        client.post("/api/agendas")
        assert etat()["provisoires"] == [prov["uuid"]]
        poste(evt(), taches=[dict(prov)])
        client.post("/api/agendas")
        assert etat()["provisoires"] == []

    def test_les_changements_restent_jusqu_a_etre_vus(self, poste):
        """Une passe sans nouveaute, une heure plus tard, ne doit pas les effacer."""
        poste(evt())
        client.post("/api/agendas")
        poste(evt(), taches=[dict(REUNION, scheduled=dans(2))])
        client.post("/api/agendas")
        assert [c["genre"] for c in etat()["changements"]] == ["ajoutee"]
        assert etat()["recalculer"] is True
        assert client.post("/api/agendas/vu").json()["success"] is True
        assert etat()["changements"] == [] and etat()["recalculer"] is False

    def test_deux_deplacements_gardent_le_premier_avant(self, poste):
        poste(evt(jours=3), taches=[dict(REUNION, scheduled=dans(2))])
        client.post("/api/agendas")
        poste(evt(jours=4), taches=[dict(REUNION, scheduled=dans(3))])
        client.post("/api/agendas")
        [c] = etat()["changements"]
        assert (c["avant"], c["apres"]) == (dans(2), dans(4))

    def test_une_reunion_passee_n_est_pas_une_nouvelle(self, poste):
        faux = poste(evt(jours=-1), taches=[dict(REUNION, scheduled=dans(-1))])
        client.post("/api/agendas")
        assert faux.imports[0][0]["status"] == "completed"
        assert etat()["changements"] == [] and etat()["recalculer"] is False

    def test_un_echec_garde_la_derniere_reussite(self, poste):
        poste(evt())
        client.post("/api/agendas")
        reussie = etat()["derniere_reussie"]

        def ferme():
            raise outlook.OutlookFerme("Outlook est fermé.")
        poste(lire=ferme)
        client.post("/api/agendas")
        assert reussie and etat()["derniere_reussie"] == reussie
        assert etat()["derniere"]["succes"] is False


class TestAutomatique:
    def test_ne_leve_jamais(self, poste, monkeypatch):
        def casse():
            raise RuntimeError("imprevu")
        poste(lire=casse)
        main_fastapi.passe_automatique()
        assert "imprevu" in etat()["derniere"]["message"]
        monkeypatch.setattr(plan_runner, "etat", lambda: {"statut": "en_cours"})
        main_fastapi.passe_automatique()          # occupe : passe son tour

    @pytest.fixture
    def calcul(self, monkeypatch):
        lances = []
        monkeypatch.setattr(plan_runner, "lancer", lambda **k: (
            lances.append(k), (True, {"statut": "en_cours"}))[1])
        return lances

    def test_calculer_lit_l_agenda_avant_l_empreinte(self, poste, calcul, monkeypatch):
        faux = poste(evt())
        monkeypatch.setattr(main_fastapi, "AGENDA_AUTO", True)
        assert client.post("/api/plan/calculer").json()["success"] is True
        rang = [i for i, c in enumerate(faux.commandes) if "import" in c]
        assert rang and "status:pending export" in faux.commandes[-1]
        assert rang[0] < len(faux.commandes) - 1
        assert len(calcul) == 1
        # Le calcul en tient compte ; la nouvelle reste a lire.
        assert etat()["recalculer"] is False and len(etat()["changements"]) == 1

    def test_calculer_malgre_outlook_ferme(self, poste, calcul, monkeypatch):
        def ferme():
            raise outlook.OutlookFerme("Outlook est fermé.")
        poste(lire=ferme)
        monkeypatch.setattr(main_fastapi, "AGENDA_AUTO", True)
        assert client.post("/api/plan/calculer").json()["success"] is True
        assert len(calcul) == 1

    def test_sans_wtm_agenda_calculer_ne_lit_pas_outlook(self, poste, calcul):
        lus = []
        poste(lire=lambda: lus.append(1) or lecture())
        client.post("/api/plan/calculer")
        assert len(calcul) == 1 and lus == []

    def test_calculer_attend_la_passe_en_cours(self, poste, calcul, monkeypatch):
        """Sinon elle ecrirait apres l'empreinte, et le plan naitrait perime."""
        poste(evt())
        monkeypatch.setattr(main_fastapi, "AGENDA_AUTO", True)
        main_fastapi._verrou_agendas.acquire()
        fil = threading.Thread(target=lambda: client.post("/api/plan/calculer"))
        try:
            fil.start()
            fil.join(0.5)
            assert calcul == []
        finally:
            main_fastapi._verrou_agendas.release()
        fil.join(10)
        assert len(calcul) == 1


class TestVerrou:
    REFUS = [{"scheduled": "20270106T080000Z"}, {"scheduled": ""}, {"estTime": "2h"},
             {"estTime": ""}, {"description": "Autre titre"}, {"tags": ["meeting", "pro"]},
             {"tags": ["fixed", "pro"]}, {"tags": []}]

    def modifier(self, corps):
        return client.put(f"/api/task/{UUID}/modify", json=corps).json()

    @pytest.mark.parametrize("corps", REFUS)
    def test_modification_refusee(self, poste, corps):
        faux = poste(taches=[REUNION])
        r = self.modifier(dict(corps, project="NPD"))
        assert r["success"] is False and "Outlook" in r["error"]
        assert faux.ecritures == []               # tout ou rien : le projet non plus

    @pytest.mark.parametrize("corps", REFUS)
    def test_tache_ordinaire_modifiable(self, poste, corps):
        faux = poste(taches=[LIBRE])
        assert self.modifier(corps)["success"] is True
        assert "modify" in faux.ecritures[0]

    def test_l_editeur_qui_renvoie_tout_passe(self, poste):
        """Il renvoie les champs inchanges : seul un changement reel est refuse."""
        faux = poste(taches=[REUNION])
        r = self.modifier({"description": "Point été", "scheduled": "20270105T080000Z",
                           "estTime": "PT45M", "tags": ["pro", "meeting", "fixed", "quick"],
                           "project": "NPD", "due": "", "priority": ""})
        assert r["success"] is True
        assert "+quick" in faux.ecritures[0] and "project:NPD" in faux.ecritures[0]

    def test_suppression(self, poste):
        faux = poste(taches=[REUNION])
        r = client.delete(f"/api/task/{UUID}/delete").json()
        assert r["success"] is False and "Outlook" in r["message"]
        assert faux.ecritures == []
        faux = poste(taches=[LIBRE])
        assert client.delete(f"/api/task/{UUID}/delete").json()["success"] is True
        assert len(faux.ecritures) == 1

    def test_figer_et_decouper(self, poste):
        faux = poste(taches=[REUNION])
        r = client.post(f"/api/task/{UUID}/figer", json={"scheduled": "20270106T080000Z"})
        assert r.status_code == 409 and "Outlook" in r.json()["detail"]
        r = client.post(f"/api/task/{UUID}/split", json={
            "sous_taches": [{"description": "a"}, {"description": "b"}]})
        assert r.status_code == 409 and "Outlook" in r.json()["detail"]
        assert faux.ecritures == []

    def test_reste_permis(self, poste):
        faux = poste(taches=[REUNION])
        for action in ("start", "stop", "done"):
            assert client.post(f"/api/task/{UUID}/{action}").json()["success"] is True
        r = client.post(f"/api/task/{UUID}/depends", json={"ajouter": [AUTRE]})
        assert r.status_code == 200
        assert len(faux.ecritures) == 4


class TestLireOutlook:
    """`outlook.lire` : seul le lancement de PowerShell est remplace."""

    def lancer(self, monkeypatch, code=0, contenu=None, erreur=None, stderr=""):
        def run(argv, **options):
            if erreur:
                raise erreur
            if contenu is not None:
                with open(argv[argv.index("-Sortie") + 1], "w", encoding="utf-8-sig") as f:
                    f.write(contenu)
            return subprocess.CompletedProcess(argv, code, "", stderr)
        monkeypatch.setattr(outlook.subprocess, "run", run)
        return outlook.lire

    def test_lecture(self, monkeypatch):
        lire = self.lancer(monkeypatch, contenu=json.dumps(lecture(evt()), ensure_ascii=False))
        assert lire()["evenements"][0]["sujet"] == "Point été"

    def test_code_3_est_outlook_ferme(self, monkeypatch):
        with pytest.raises(outlook.OutlookFerme):
            self.lancer(monkeypatch, code=3)()

    @pytest.mark.parametrize("cas", [
        {"code": 1, "stderr": "COM casse"}, {"contenu": "{tronque"}, {"contenu": "[]"}, {},
        {"erreur": subprocess.TimeoutExpired("powershell", 1)},
        {"erreur": FileNotFoundError("powershell")}])
    def test_echecs(self, monkeypatch, cas):
        with pytest.raises(outlook.ErreurOutlook):
            self.lancer(monkeypatch, **cas)()


# --------------------------------------------------------------------------
# Vraie base Taskwarrior jetable
# --------------------------------------------------------------------------

@pytest.fixture
def vraie_base(tmp_path, monkeypatch):
    donnees = tmp_path / "data"
    donnees.mkdir()
    taskrc = tmp_path / "taskrc"
    taskrc.write_text(
        "data.location={}\nconfirmation=off\nverbose=nothing\n"
        "uda.estTime.type=duration\nuda.agendaId.type=string\n".format(donnees.as_posix()),
        encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k != "TASKDATA"}
    env.update(TASKRC=str(taskrc), TW_WEB="1")
    monkeypatch.setattr(main_fastapi, "_TW_ENV", env)
    monkeypatch.setattr(main_fastapi, "DEVELOPER_MODE", False)
    monkeypatch.setattr(main_fastapi, "AGENDAS_ETAT", str(tmp_path / "etat.json"))
    if donnees.as_posix() not in main_fastapi.run_task_command("task _show").stdout:
        pytest.fail("isolation Taskwarrior non confirmee : aucune ecriture tentee")
    return lambda: json.loads(main_fastapi.run_task_command("task export").stdout)


def test_cycle_de_vie_sur_une_vraie_base(vraie_base, monkeypatch):
    def passe(*evenements):
        monkeypatch.setattr(outlook, "lire", lambda: lecture(*evenements))
        r = client.post("/api/agendas").json()
        assert r["success"] is True, r
        return [c["genre"] for c in r["data"]["changements"]]

    temoin = evt(id="CD", jours=5, sujet="Témoin")
    assert passe(evt(), temoin) == ["ajoutee", "ajoutee"]
    assert passe(evt(), temoin) == []
    uuid = next(t["uuid"] for t in vraie_base() if t["description"] == "Point été")
    assert client.put(f"/api/task/{uuid}/modify", json={"project": "NPD"}).json()["success"]

    assert passe(evt(jours=3), temoin) == ["deplacee"]
    r = client.post(f"/api/task/{uuid}/figer", json={"scheduled": dans(9)})
    assert r.status_code == 409
    [t] = [t for t in vraie_base() if t["uuid"] == uuid]
    assert (t["scheduled"], t["project"], t["status"]) == (dans(3), "NPD", "pending")

    assert passe(temoin) == ["annulee"]
    assert {t["uuid"]: t["status"] for t in vraie_base()}[uuid] == "deleted"
    assert passe(evt(jours=3), temoin) == ["ajoutee"]
    assert len(vraie_base()) == 2


def test_uda_absente_sur_une_vraie_base(vraie_base, monkeypatch, tmp_path):
    rc = tmp_path / "taskrc"
    rc.write_text(rc.read_text(encoding="utf-8").replace("uda.agendaId.type=string\n", ""),
                  encoding="utf-8")
    monkeypatch.setattr(outlook, "lire", lambda: lecture(evt()))
    assert "agendaId" in client.post("/api/agendas").json()["error"]
    assert vraie_base() == []
