#!/usr/bin/env python3
"""
Contrat de la fiche d'un objectif (docs/objectifs.md, docs/tags.md `+goal`).

Un objectif est une tache `+goal`. Champs natifs : description (phrase),
project (racine), scheduled (debut), due (fin). Le reste tient dans UNE
annotation ASCII, reecrite en entiere a chaque modification :

    goal: nature=frequency target=10 tolerance=20% slots=sat-13:00-17:00

- nature : deliverable, frequency ou time ;
- target : un seul chiffre. Frequence : un nombre de taches. Temps : une
  duree, stockee en minutes (`1350min`, `22h` accepte a la lecture).
  Livrable : pas de target (la mesure est la pile restante) ;
- tolerance : pourcentage, obligatoire pour frequence et temps, jamais 0
  (« tous les les jours sans exception » est refuse) ; absente pour un livrable ;
- slots : creneaux exclusifs de la semaine type, `jour-HH:MM-HH:MM`
  separes par des virgules, sans chevauchement.

Logique pure, sans Taskwarrior : objectifs.py.
"""

import pytest

import objectifs
from objectifs import ErreurFiche

U = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
MAINTENANT = "20261218T090000Z"


def fiche(**surcharges):
    f = {
        "phrase": "10 seances de course d'orientation",
        "projet": "CO",
        "debut": "20270101T000000Z",
        "fin": "20270331T000000Z",
        "nature": "frequency",
        "cible": 10,
        "tolerance": 20,
        "creneaux": [{"jour": "sat", "debut": "13:00", "fin": "17:00"}],
    }
    f.update(surcharges)
    return f


# --- annotation : lecture et ecriture -------------------------------------

def test_ecrire_annotation_frequence():
    assert objectifs.ecrire_annotation(fiche()) == (
        "goal: nature=frequency target=10 tolerance=20% slots=sat-13:00-17:00")


def test_ecrire_annotation_temps_en_minutes_et_plusieurs_creneaux():
    f = fiche(nature="time", cible=1350, creneaux=[
        {"jour": "mon", "debut": "07:00", "fin": "07:15"},
        {"jour": "tue", "debut": "07:00", "fin": "07:15"},
    ])
    assert objectifs.ecrire_annotation(f) == (
        "goal: nature=time target=1350min tolerance=20% "
        "slots=mon-07:00-07:15,tue-07:00-07:15")


def test_ecrire_annotation_livrable_sans_cible_ni_tolerance_ni_creneau():
    f = fiche(nature="deliverable", cible=None, tolerance=None, creneaux=[])
    assert objectifs.ecrire_annotation(f) == "goal: nature=deliverable"


@pytest.mark.parametrize("f", [
    fiche(),
    fiche(nature="time", cible=90, creneaux=[]),
    fiche(nature="deliverable", cible=None, tolerance=None, creneaux=[]),
])
def test_aller_retour(f):
    lu = objectifs.lire_annotation(objectifs.ecrire_annotation(f))
    for cle in ("nature", "cible", "tolerance", "creneaux"):
        assert lu[cle] == f[cle]


def test_lire_cible_temps_en_heures():
    lu = objectifs.lire_annotation("goal: nature=time target=22h tolerance=10%")
    assert lu["cible"] == 22 * 60


@pytest.mark.parametrize("texte", [
    "goal: nature=frequency target=10 tolerance=20% couleur=bleu",  # cle inconnue
    "goal: target=10 tolerance=20%",                                # pas de nature
    "goal: nature=frequency target=dix tolerance=20%",
    "goal: nature=frequency target=10 tolerance=20",                # sans %
    "goal: nature=frequency target=10 target=12 tolerance=20%",     # cle en double
    "goal: nature=frequency target=10 tolerance=20% slots=samedi-13:00-17:00",
    "goal: nature=frequency target=10 tolerance=20% slots=sat-13h-17h",
    "pas une annotation d'objectif",
])
def test_lire_annotation_malformee(texte):
    with pytest.raises(ErreurFiche):
        objectifs.lire_annotation(texte)


# --- validation de la fiche complete ---------------------------------------

def test_fiche_valide():
    assert objectifs.valider_fiche(fiche()) == []


@pytest.mark.parametrize("surcharges, mot", [
    ({"phrase": "  "}, "phrase"),
    ({"phrase": "Grec chaque jour \u00e9t\u00e9"}, None),          # accents permis dans la phrase
    ({"projet": ""}, "projet"),
    ({"debut": None}, "debut"),
    ({"fin": None}, "fin"),
    ({"debut": "20270401T000000Z"}, "fin"),                        # debut apres fin
    ({"nature": "habitude"}, "nature"),
    ({"cible": None}, "cible"),
    ({"cible": 0}, "cible"),
    ({"tolerance": None}, "tolerance"),
    ({"tolerance": 0}, "tolerance"),                               # sans exception : refuse
    ({"tolerance": 100}, "tolerance"),
    ({"creneaux": [{"jour": "sat", "debut": "17:00", "fin": "13:00"}]}, "creneau"),
    ({"creneaux": [{"jour": "sat", "debut": "13:00", "fin": "17:00"},
                   {"jour": "sat", "debut": "16:00", "fin": "18:00"}]}, "chevauch"),
    ({"nature": "deliverable", "cible": 3, "tolerance": None}, "cible"),
    ({"nature": "deliverable", "cible": None, "tolerance": 20}, "tolerance"),
])
def test_fiche_invalide(surcharges, mot):
    erreurs = objectifs.valider_fiche(fiche(**surcharges))
    if mot is None:
        assert erreurs == []
    else:
        assert erreurs, surcharges
        assert any(mot in e.lower() for e in erreurs), erreurs


def test_creneaux_contigus_ne_se_chevauchent_pas():
    f = fiche(creneaux=[{"jour": "sat", "debut": "13:00", "fin": "15:00"},
                        {"jour": "sat", "debut": "15:00", "fin": "17:00"}])
    assert objectifs.valider_fiche(f) == []


# --- tache Taskwarrior <-> fiche --------------------------------------------

def tache_objectif(**surcharges):
    t = {
        "uuid": U,
        "status": "pending",
        "entry": "20261201T080000Z",
        "description": "10 seances de course d'orientation",
        "project": "CO",
        "scheduled": "20270101T000000Z",
        "due": "20270331T000000Z",
        "tags": ["goal", "perso"],
        "annotations": [
            {"entry": "20261201T080000Z", "description": "note libre"},
            {"entry": "20261202T080000Z",
             "description": "goal: nature=frequency target=8 tolerance=25%"},
            {"entry": "20261210T080000Z",
             "description": "goal: nature=frequency target=10 tolerance=20% "
                            "slots=sat-13:00-17:00"},
        ],
    }
    t.update(surcharges)
    return t


def test_est_objectif():
    assert objectifs.est_objectif(tache_objectif())
    assert not objectifs.est_objectif({"tags": ["perso"]})
    assert not objectifs.est_objectif({})


def test_lire_fiche_prend_l_annotation_la_plus_recente():
    f = objectifs.lire_fiche(tache_objectif())
    assert f["uuid"] == U
    assert f["phrase"] == "10 seances de course d'orientation"
    assert f["projet"] == "CO"
    assert f["debut"] == "20270101T000000Z"
    assert f["fin"] == "20270331T000000Z"
    assert f["cible"] == 10 and f["tolerance"] == 20
    assert f["creneaux"] == [{"jour": "sat", "debut": "13:00", "fin": "17:00"}]


def test_lire_fiche_a_egalite_de_date_la_derniere_ajoutee_fait_foi():
    """`entry` est a la seconde : une fiche reecrite par le serveur MCP dans la meme
    seconde que la precedente doit quand meme l'emporter (ordre d'ajout)."""
    meme = "20261210T080000Z"
    t = tache_objectif(annotations=[
        {"entry": meme, "description": "goal: nature=frequency target=8 tolerance=25%"},
        {"entry": meme, "description": "goal: nature=frequency target=10 tolerance=20%"},
    ])
    assert objectifs.lire_fiche(t)["cible"] == 10


def test_lire_fiche_sans_annotation_goal():
    t = tache_objectif(annotations=[])
    with pytest.raises(ErreurFiche):
        objectifs.lire_fiche(t)


def test_tache_pour_import_nouvel_objectif():
    t = objectifs.tache_pour_import(None, fiche(), MAINTENANT, uuid=U)
    assert t["uuid"] == U
    assert t["status"] == "pending"
    assert t["entry"] == MAINTENANT
    assert t["description"] == "10 seances de course d'orientation"
    assert t["project"] == "CO"
    assert t["scheduled"] == "20270101T000000Z"
    assert t["due"] == "20270331T000000Z"
    assert t["tags"] == ["goal"]
    assert t["annotations"] == [{
        "entry": MAINTENANT,
        "description": "goal: nature=frequency target=10 tolerance=20% "
                       "slots=sat-13:00-17:00",
    }]


def test_tache_pour_import_remplace_toutes_les_annotations_goal():
    existante = tache_objectif(urgency=3.2, id=7)
    t = objectifs.tache_pour_import(existante, fiche(cible=12), MAINTENANT)
    assert t["uuid"] == U and t["entry"] == "20261201T080000Z"
    descriptions = [a["description"] for a in t["annotations"]]
    assert descriptions == [
        "note libre",
        "goal: nature=frequency target=12 tolerance=20% slots=sat-13:00-17:00",
    ]
    assert t["tags"] == ["goal", "perso"]           # tags existants gardes
    assert "urgency" not in t and "id" not in t     # champs calcules retires
    assert existante["annotations"][1]["description"].startswith("goal:")  # non muee


def test_tache_pour_import_refuse_une_fiche_invalide():
    with pytest.raises(ErreurFiche):
        objectifs.tache_pour_import(None, fiche(tolerance=0), MAINTENANT, uuid=U)


# --- tags de la fiche (contexte de l'accueil, 2026-12-22) ---------------------
#
# Un objectif appartient a un contexte par ses tags, comme toute tache : le
# filtre de contexte habituel s'applique. La fiche porte `tags` = les tags de la
# tache hors `goal`. A l'ecriture, une liste fournie remplace les tags (goal
# toujours garde, sans doublon) ; une fiche sans `tags` garde ceux de la tache.

def test_lire_fiche_rend_les_tags_hors_goal():
    t = tache_objectif(tags=["perso", "goal", "sport"])
    assert objectifs.lire_fiche(t)["tags"] == ["perso", "sport"]


def test_lire_fiche_sans_tags_liste_vide():
    t = tache_objectif()
    t.pop("tags", None)
    assert objectifs.lire_fiche(t)["tags"] == []


def test_tache_pour_import_nouvel_objectif_avec_tags():
    t = objectifs.tache_pour_import(None, fiche(tags=["perso", "goal"]), MAINTENANT, uuid=U)
    assert t["tags"] == ["goal", "perso"]


def test_tache_pour_import_tags_fournis_remplacent():
    existante = tache_objectif()                      # tags ["goal", "perso"]
    t = objectifs.tache_pour_import(existante, fiche(tags=["pro"]), MAINTENANT)
    assert t["tags"] == ["goal", "pro"]


def test_tache_pour_import_liste_vide_ne_garde_que_goal():
    t = objectifs.tache_pour_import(tache_objectif(), fiche(tags=[]), MAINTENANT)
    assert t["tags"] == ["goal"]


def test_tache_pour_import_tags_absents_gardent_l_existant():
    t = objectifs.tache_pour_import(tache_objectif(), fiche(tags=None), MAINTENANT)
    assert t["tags"] == ["goal", "perso"]


@pytest.mark.parametrize("tag", ["", "a b", "+perso", "-pro", "1x", "pro,perso"])
def test_tag_invalide_refuse(tag):
    erreurs = objectifs.valider_fiche(fiche(tags=["perso", tag]))
    assert any("tag" in e.lower() for e in erreurs), erreurs


@pytest.mark.parametrize("tags", [["perso"], ["pro", "sport_2"], ["été"], []])
def test_tags_valides(tags):
    assert objectifs.valider_fiche(fiche(tags=tags)) == []
