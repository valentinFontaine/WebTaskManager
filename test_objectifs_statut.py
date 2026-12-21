#!/usr/bin/env python3
"""
Contrat du statut d'un objectif (docs/objectifs.md, « Statut »).

    objectifs.statut_objectif(fiche, taches, maintenant) -> dict

`fiche` vient de `lire_fiche`, `taches` est un export Taskwarrior (toutes
les taches, quel que soit leur statut), `maintenant` une date Taskwarrior UTC.

Retour : {"statut", "realise", "attendu", "cible", "sans_duree"}.

- Livrable : "non_calcule" tant que le solveur n'a pas ete valide ; jamais
  un statut invente. Les autres champs valent None.
- Frequence : realise = nombre de taches terminees ; temps : somme de leur
  estTime, en minutes. Comptent les taches `completed` du sous-arbre du
  projet (racine ou racine.*), dont `end` tombe dans [debut, fin] ; la tache
  `+goal` elle-meme est exclue.
- Temps : une tache terminee sans estTime lisible compte 0 et est comptee
  dans `sans_duree`, pour qu'on la voie.
- attendu = cible x part ecoulee de la periode (lineaire, borne a [0, cible]).
- Avant le debut : "non_commence". En cours : "a_l_heure" si realise >=
  attendu, "a_risque" si realise >= attendu x (1 - tolerance), "en_retard"
  sinon. Apres la fin : "atteint" si realise >= cible (la tolerance
  ne sert qu'en cours de route), "non_atteint" sinon.

Logique pure, sans Taskwarrior : objectifs.py.
"""

import pytest

import objectifs

# Periode de 100 jours : le prorata tombe juste.
DEBUT = "20270101T000000Z"
JOUR_50 = "20270220T000000Z"
FIN = "20270411T000000Z"
APRES_FIN = "20270411T000001Z"
# La fin est incluse : goals.js la pose a 23:59:59 locale du jour saisi.


def fiche(**surcharges):
    f = {
        "uuid": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        "phrase": "10 seances de course d'orientation",
        "projet": "CO",
        "debut": DEBUT,
        "fin": FIN,
        "nature": "frequency",
        "cible": 10,
        "tolerance": 20,
        "creneaux": [],
    }
    f.update(surcharges)
    return f


def faite(projet="CO", end="20270110T120000Z", **autres):
    t = {"status": "completed", "project": projet, "end": end,
         "description": "seance"}
    t.update(autres)
    return t


def faites(n, **autres):
    return [faite(**autres) for _ in range(n)]


# --- livrable -----------------------------------------------------------------

def test_livrable_non_calcule():
    f = fiche(nature="deliverable", cible=None, tolerance=None)
    s = objectifs.statut_objectif(f, faites(3), JOUR_50)
    assert s["statut"] == "non_calcule"
    assert s["realise"] is None and s["attendu"] is None


# --- frequence : les trois etats en cours --------------------------------------

@pytest.mark.parametrize("n, statut", [
    (6, "a_l_heure"),   # au-dessus de l'attendu : bonus
    (5, "a_l_heure"),   # attendu au jour 50 : 10 x 50/100 = 5
    (4, "a_risque"),    # 4 >= 5 x 0,8 : borne incluse
    (3, "en_retard"),
])
def test_frequence_en_cours(n, statut):
    s = objectifs.statut_objectif(fiche(), faites(n), JOUR_50)
    assert s["statut"] == statut
    assert s["realise"] == n
    assert s["attendu"] == pytest.approx(5)
    assert s["cible"] == 10
    assert s["sans_duree"] == 0


def test_au_debut_rien_n_est_attendu():
    s = objectifs.statut_objectif(fiche(), [], DEBUT)
    assert s["statut"] == "a_l_heure"
    assert s["attendu"] == pytest.approx(0)


def test_avant_le_debut():
    s = objectifs.statut_objectif(fiche(), [], "20261221T090000Z")
    assert s["statut"] == "non_commence"
    assert s["realise"] == 0


# --- fin de periode -------------------------------------------------------------

@pytest.mark.parametrize("n, statut", [
    (10, "atteint"),
    (12, "atteint"),
    (9, "non_atteint"),   # la tolerance ne joue pas a la fin
])
def test_a_la_fin(n, statut):
    s = objectifs.statut_objectif(fiche(), faites(n), APRES_FIN)
    assert s["statut"] == statut
    assert s["attendu"] == pytest.approx(10)


def test_apres_la_fin_l_attendu_reste_la_cible():
    s = objectifs.statut_objectif(fiche(), faites(10), "20271201T000000Z")
    assert s["statut"] == "atteint"
    assert s["attendu"] == pytest.approx(10)


# --- quelles taches comptent ------------------------------------------------------

def test_seules_comptent_les_taches_terminees_du_sous_arbre_dans_la_periode():
    taches = [
        faite(),                                   # compte
        faite(projet="CO.cartes"),                 # sous-projet : compte
        faite(projet="COURSE"),                    # meme prefixe, autre projet
        faite(projet="Grec"),
        faite(projet=None),
        faite(status="pending"),
        faite(status="deleted"),
        faite(end="20261231T230000Z"),             # avant le debut
        faite(end=FIN),                            # fin incluse : compte
        faite(end=APRES_FIN),                      # apres la fin
        faite(tags=["goal"]),                      # l'objectif lui-meme
    ]
    s = objectifs.statut_objectif(fiche(), taches, "20270501T000000Z")
    assert s["realise"] == 3


def test_a_la_derniere_seconde_on_est_encore_en_cours():
    s = objectifs.statut_objectif(fiche(), faites(9), FIN)
    assert s["statut"] == "a_risque"   # 9 >= 10 x 0,8, la journee n'est pas finie


def test_une_tache_terminee_apres_maintenant_n_existe_pas_encore():
    # Sans objet en vrai, mais le calcul ne doit pas lire l'avenir.
    taches = [faite(end="20270301T000000Z")]
    s = objectifs.statut_objectif(fiche(), taches, JOUR_50)
    assert s["realise"] == 0


# --- temps -----------------------------------------------------------------------

def fiche_temps(**surcharges):
    return fiche(phrase="grec", projet="Grec", nature="time",
                 cible=1500, tolerance=20, **surcharges)


@pytest.mark.parametrize("est, minutes", [
    ("PT15M", 15),
    ("PT1H30M", 90),
    ("PT1H", 60),
    ("PT1800S", 30),
    ("P1D", 1440),
])
def test_temps_lit_les_durees_iso(est, minutes):
    taches = [faite(projet="Grec", estTime=est)]
    s = objectifs.statut_objectif(fiche_temps(), taches, JOUR_50)
    assert s["realise"] == minutes


def test_temps_en_cours():
    # attendu au jour 50 : 1500 x 0,5 = 750 min ; 5 seances de 2 h = 600 >= 600
    taches = faites(5, projet="Grec", estTime="PT2H")
    s = objectifs.statut_objectif(fiche_temps(), taches, JOUR_50)
    assert s["attendu"] == pytest.approx(750)
    assert s["realise"] == 600
    assert s["statut"] == "a_risque"


def test_temps_tache_sans_duree_comptee_zero_et_signalee():
    taches = [faite(projet="Grec", estTime="PT30M"),
              faite(projet="Grec"),
              faite(projet="Grec", estTime="n'importe quoi")]
    s = objectifs.statut_objectif(fiche_temps(), taches, JOUR_50)
    assert s["realise"] == 30
    assert s["sans_duree"] == 2


def test_frequence_ignore_estTime():
    taches = [faite(estTime="PT2H"), faite()]
    s = objectifs.statut_objectif(fiche(), taches, JOUR_50)
    assert s["realise"] == 2
    assert s["sans_duree"] == 0
