#!/usr/bin/env python3
"""
Contrat du 2026-12-29 : le serveur reste reactif, et ferme au reseau.

- L'heritage d'urgence, calcule par Taskwarrior, coute 4 s sur 5 a l'export. Les
  routes exportent sans lui, et `urgences.heriter` le recalcule a l'identique :
  max(son urgence, celles des taches ouvertes qu'elle bloque) + 0.01. Regle mesuree
  sur le fork 3.5.0.6 (498 taches, ecart nul), y compris quand la tache depasse deja
  celles qu'elle bloque.
- Une commande lente ne bloque plus les autres requetes.
- Les ecritures restent une a une (`task add` puis `+LATEST` est une sequence).
- `python main_fastapi.py` n'ecoute que ce PC, sauf WTM_HOTE.
- Un clic dans la console ne fige plus le serveur (mode QuickEdit coupe).

Taskwarrior est entierement simule : aucune base n'est touchee.
"""

import asyncio
import importlib
import inspect
import json
import os
import re
import runpy
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

import config
import console
import main_fastapi
import urgences
from fastapi_models import CommandResult
from main_fastapi import app

client = TestClient(app)
RACINE = os.path.dirname(os.path.abspath(__file__))


def uid(n):
    return f"00000000-0000-4000-8000-{n:012d}"


def ok(stdout=""):
    return CommandResult(success=True, stdout=stdout, stderr="", returncode=0)


def tache(n, urgence, depends=(), **champs):
    t = {"uuid": uid(n), "id": n, "description": f"T{n}", "status": "pending",
         "urgency": urgence, **champs}
    if depends:
        t["depends"] = [uid(d) for d in depends]
    return t


class TestHeritage:
    def valeurs(self, taches, graphe=None):
        urgences.heriter(taches, graphe if graphe is not None else taches)
        return [t["urgency"] for t in taches]

    def test_une_tache_bloquante_herite_de_la_plus_urgente(self):
        assert self.valeurs([tache(1, 2.0), tache(2, 9.0, [1]), tache(3, 4.0, [1])]) \
            == pytest.approx([9.01, 9.0, 4.0])

    def test_l_heritage_remonte_toute_la_chaine(self):
        assert self.valeurs([tache(1, 1.0), tache(2, 2.0, [1]), tache(3, 8.0, [2])]) \
            == pytest.approx([8.02, 8.01, 8.0])

    def test_bloquante_deja_plus_urgente_gagne_quand_meme_un_centieme(self):
        assert self.valeurs([tache(1, 10.0), tache(2, 3.0, [1])]) == pytest.approx([10.01, 3.0])

    def test_successeur_hors_de_la_liste_affichee(self):
        liste = [tache(1, 2.0)]
        assert self.valeurs(liste, [tache(1, 2.0), tache(2, 7.0, [1])]) == pytest.approx([7.01])

    def test_tache_absente_du_graphe_inchangee(self):
        assert self.valeurs([tache(1, 5.0, status="completed")], []) == [5.0]

    def test_chaine_longue_et_cycle_ne_plantent_pas(self):
        n = 3000
        chaine = [tache(i, float(i == n), [i - 1] if i > 1 else []) for i in range(1, n + 1)]
        assert self.valeurs(chaine)[0] == pytest.approx(1 + 0.01 * (n - 1))
        assert len(self.valeurs([tache(1, 1.0, [2]), tache(2, 2.0, [1])])) == 2


GRAPHE = [tache(1, 2.0), tache(2, 5.0), tache(3, 9.0, [1], wait="20990101T000000Z")]


def faux_task(commandes, graphe=GRAPHE):
    """Simule task : la tache 3, en sommeil, n'est rendue que par l'export du graphe."""
    def _run(commande):
        commandes.append(commande)
        if "export" not in commande:
            return ok("")
        if urgences.FILTRE_OUVERTES in commande:
            return ok(json.dumps(graphe))
        if "status:pending" in commande:
            return ok(json.dumps([t for t in graphe if "wait" not in t]))
        return ok("[]")
    return _run


class TestRoutesSansHeritageTaskwarrior:
    def appeler(self, chemin, graphe=GRAPHE):
        commandes = []
        with patch("main_fastapi.run_task_command", side_effect=faux_task(commandes, graphe)):
            reponse = client.get(chemin)
        assert reponse.status_code == 200, reponse.text
        lourdes = [c for c in commandes if "export" in c and "status:pending" in c]
        assert lourdes and all("rc.urgency.inherit=off" in c for c in lourdes), lourdes
        return reponse.json()

    def test_liste_dans_l_ordre_de_taskwarrior(self):
        taches = self.appeler("/api/tasks")["tasks"]
        assert [t["id"] for t in taches] == [1, 2]
        assert taches[0]["urgency"] == pytest.approx(9.01)

    def test_revue_a_trier_dans_l_ordre_de_taskwarrior(self):
        assert [t["id"] for t in self.appeler("/api/revue")["a_trier"]] == [1, 2]

    def test_prochaine_tache_d_un_objectif(self):
        import objectifs
        projet = [{**t, "project": "p"} for t in GRAPHE]
        objectif = tache(9, 0.0, tags=["goal"], project="p")
        fiche = {"uuid": uid(9), "projet": "p", "nature": "deliverable"}
        with patch.object(objectifs, "lire_fiche", return_value=fiche), \
                patch.object(main_fastapi, "_ajouter_statuts"):
            corps = self.appeler("/api/goals", projet + [objectif])
        assert corps["goals"][0]["prochaine"]["uuid"] == uid(1)

    @pytest.mark.parametrize("chemin", ["/api/graphe?projet=p"])
    def test_routes_qui_ne_lisent_pas_l_urgence(self, chemin):
        self.appeler(chemin)

    def test_echec_du_graphe_signale_et_non_masque(self):
        def _run(commande):
            if urgences.FILTRE_OUVERTES in commande:
                return CommandResult(success=False, stdout="", stderr="verrou", returncode=2)
            return ok(json.dumps([tache(1, 2.0)]))
        with patch("main_fastapi.run_task_command", side_effect=_run):
            corps = client.get("/api/tasks").json()
        assert corps["success"] is False and corps["tasks"] is None


class TestServeurNonBloque:
    #: Routes `async` admises : elles ne lancent aucune commande sur la boucle.
    ASYNC_ADMISES = {"calculer_plan", "etat_plan", "get_client_config", "get_kanban_columns",
                     "read_root", "read_static_files", "get_tags"}

    @pytest.mark.parametrize("methode, chemin", [
        ("GET", "/api/tasks"), ("GET", "/api/contexts"), ("POST", "/api/plan/calculer")])
    def test_repond_pendant_une_commande_lente(self, methode, chemin):
        partie, liberer = threading.Event(), threading.Event()
        liberee_a_temps = []

        def lente(commande):
            partie.set()
            liberee_a_temps.append(liberer.wait(3))
            return CommandResult(success=False, stdout="", stderr="x", returncode=1)

        async def scenario():
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                longue = asyncio.create_task(c.request(methode, chemin))
                while not partie.is_set() and not longue.done():
                    await asyncio.sleep(0.01)
                assert (await c.get("/api/config")).status_code == 200
                liberer.set()
                await longue

        with patch("main_fastapi.run_task_command", side_effect=lente), \
                patch("main_fastapi._ctx_cache_ts", 0.0), \
                patch("main_fastapi.plan_runner.lancer", return_value=(False, "essai")):
            asyncio.run(scenario())
        assert liberee_a_temps and all(liberee_a_temps)

    def test_aucune_route_asynchrone_non_prevue(self):
        asynchrones = {r.endpoint.__name__ for r in app.routes
                       if getattr(r, "endpoint", None) and r.path.startswith(("/api", "/{"))
                       and inspect.iscoroutinefunction(r.endpoint)}
        assert asynchrones <= self.ASYNC_ADMISES, asynchrones - self.ASYNC_ADMISES


class TestEcrituresUneAUne:
    def test_deux_creations_simultanees_ne_se_melangent_pas(self):
        """`+LATEST` lu apres l'ajout d'un autre rendrait la mauvaise tache."""
        base, garde = [], threading.Lock()

        def _run(commande):
            ajout = re.match(r'task add "(.+?)"', commande)
            if ajout:
                with garde:
                    base.append({"uuid": uid(len(base)), "description": ajout.group(1)})
                time.sleep(0.1)          # l'autre creation a tout le temps de passer
                return ok()
            return ok(json.dumps([base[-1]]))

        with patch("main_fastapi.run_task_command", side_effect=_run), \
                ThreadPoolExecutor(4) as pool:
            noms = [f"tache {i}" for i in range(4)]
            reponses = list(pool.map(
                lambda n: client.post("/api/task/add", json={"description": n}).json(), noms))
        assert len(base) == 4
        assert [r["task"]["description"] for r in reponses] == noms

    def test_toutes_les_routes_d_ecriture_prennent_le_verrou(self):
        """Tient le verrou : aucune commande ne doit partir."""
        hors = {"/api/plan/calculer", "/api/import/apercu", "/api/agendas", "/api/agendas/vu",
                "/api/sync"}     # lecture seule, ou verrou pris plus bas dans la fonction
        ecritures = {r.path: r.endpoint for r in app.routes
                     if getattr(r, "methods", None) and r.methods & {"POST", "PUT", "DELETE"}}
        assert len(ecritures) > 15
        sans = [p for p, f in ecritures.items()
                if p not in hors and not getattr(f, "ecriture", False)]
        assert not sans


class TestAdresse:
    def lancer(self):
        with patch("uvicorn.run") as run, patch("console.sans_quickedit") as sans:
            runpy.run_path(os.path.join(RACINE, "main_fastapi.py"), run_name="__main__")
        assert run.call_count == 1
        assert sans.call_count == 1
        return run.call_args.kwargs["host"]

    def test_par_defaut_ce_pc_seulement(self, monkeypatch):
        monkeypatch.delenv("WTM_HOTE", raising=False)
        importlib.reload(config)
        assert self.lancer() == "127.0.0.1"

    def test_adresse_reglable(self, monkeypatch):
        monkeypatch.setenv("WTM_HOTE", "0.0.0.0")
        try:
            importlib.reload(config)
            assert self.lancer() == "0.0.0.0"
        finally:
            monkeypatch.undo()
            importlib.reload(config)


class TestConsole:
    def test_quickedit_retire_le_reste_garde(self):
        # 0x1F7 : mode courant d'une console, QuickEdit (0x40) compris.
        assert console.mode_sans_quickedit(0x1F7) == 0x1B7
        # Windows ignore le retrait sans ENABLE_EXTENDED_FLAGS (0x80).
        assert console.mode_sans_quickedit(0x47) == 0x87

    def test_sans_console_ne_leve_pas(self):
        with console.sans_quickedit():
            pass

    @pytest.mark.skipif(os.name != "nt", reason="console Windows")
    def test_vraie_console(self, tmp_path):
        """Dans une console neuve, invisible : le mode change vraiment, puis revient.
        Une premiere version ouvrait mal CONIN$ et ne faisait rien, sans le dire."""
        sortie = tmp_path / "modes.txt"
        script = tmp_path / "essai.py"
        script.write_text(f"""
import ctypes, msvcrt, os, sys
sys.path.insert(0, {RACINE!r})
import console
noyau = ctypes.WinDLL('kernel32')
h = ctypes.c_void_p(msvcrt.get_osfhandle(os.open('CONIN$', os.O_RDWR)))
def mode():
    m = ctypes.c_uint32()
    assert noyau.GetConsoleMode(h, ctypes.byref(m))
    return bool(m.value & console.QUICKEDIT)
noyau.SetConsoleMode(h, 0x1F7)
modes = [mode()]
with console.sans_quickedit():
    modes.append(mode())
modes.append(mode())
open({str(sortie)!r}, 'w').write(repr(modes))
""", encoding="utf-8")
        cache = subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=0)
        subprocess.run([sys.executable, str(script)], check=True, timeout=30,
                       creationflags=subprocess.CREATE_NEW_CONSOLE, startupinfo=cache)
        assert sortie.read_text() == "[True, False, True]"
