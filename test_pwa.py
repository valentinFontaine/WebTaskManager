#!/usr/bin/env python3
"""Contrat de la PWA (etape 4 du chantier synchro-taskchampion).

But : ouvrir WebTaskManager en plein ecran depuis l'ecran d'accueil du telephone
(Chrome Android, serveur sur http://localhost, contexte sur).

- `/manifest.webmanifest` : route dediee (comme `/modele-import.csv`), pour imposer
  `application/manifest+json` sans dependre de la table mimetypes de l'OS.
- Le manifeste porte ce que Chrome exige pour proposer l'installation : name,
  short_name, start_url, display standalone, une icone PNG 192 et une 512, plus une
  icone `maskable` (Android decoupe l'icone dans sa forme).
- Chaque icone annoncee est servie en image/png, aux dimensions annoncees.
- Les pages de l'appli liees par la barre de navigation declarent le manifeste et
  la couleur de theme dans leur <head> (statique : Chrome lit le manifeste au
  chargement).
- Pas de service worker : Chrome n'en exige plus pour installer, et un cache hors
  ligne contredirait le `Cache-Control: no-cache` voulu apres un `git pull`.
"""
import json
import os
import re
import struct
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi.testclient import TestClient

from main_fastapi import app

client = TestClient(app)

PAGES_APPLI = ["index.html", "calendar-planner.html", "kanban.html", "graphe.html", "import.html"]


def dimensions_png(contenu):
    """(largeur, hauteur) lues dans l'en-tete IHDR d'un PNG."""
    assert contenu[:8] == b"\x89PNG\r\n\x1a\n", "pas un PNG"
    return struct.unpack(">II", contenu[16:24])


@pytest.fixture(scope="module")
def manifeste():
    reponse = client.get("/manifest.webmanifest")
    assert reponse.status_code == 200
    assert reponse.headers["content-type"].startswith("application/manifest+json")
    return json.loads(reponse.content)


def test_champs_exiges_pour_l_installation(manifeste):
    assert manifeste["name"]
    assert manifeste["short_name"]
    assert len(manifeste["short_name"]) <= 12, "tronque sous l'icone sinon"
    assert manifeste["start_url"] == "/"
    assert manifeste["scope"] == "/"
    assert manifeste["display"] == "standalone"
    assert re.fullmatch(r"#[0-9a-fA-F]{6}", manifeste["theme_color"])
    assert re.fullmatch(r"#[0-9a-fA-F]{6}", manifeste["background_color"])


def test_icones_192_512_et_masquable(manifeste):
    icones = manifeste["icons"]
    tailles_any = {i["sizes"] for i in icones if "any" in i.get("purpose", "any").split()}
    assert {"192x192", "512x512"} <= tailles_any
    assert any("maskable" in i.get("purpose", "").split() for i in icones)


def test_chaque_icone_est_servie_aux_dimensions_annoncees(manifeste):
    for icone in manifeste["icons"]:
        assert icone["type"] == "image/png"
        reponse = client.get(icone["src"])
        assert reponse.status_code == 200, icone["src"]
        assert reponse.headers["content-type"] == "image/png", icone["src"]
        largeur, hauteur = dimensions_png(reponse.content)
        assert f"{largeur}x{hauteur}" == icone["sizes"], icone["src"]


@pytest.mark.parametrize("page", PAGES_APPLI)
def test_page_declare_manifeste_et_theme(page, manifeste):
    html = client.get("/" + page).text
    tete = html.split("</head>", 1)[0]
    assert '<link rel="manifest" href="/manifest.webmanifest">' in tete
    couleur = re.search(r'<meta name="theme-color" content="(#[0-9a-fA-F]{6})">', tete)
    assert couleur, "theme-color absent"
    assert couleur.group(1).lower() == manifeste["theme_color"].lower()
    assert re.search(r'<link rel="icon" [^>]*href="/icons/[^"]+\.png"', tete), "favicon absent"
