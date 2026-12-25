"""Semaine type : les blocs (Travail, Temps perso...). Logique pure.

Un bloc est une tache Taskwarrior +timeblock, endormie pour n'apparaitre dans
aucune liste. Son nom est la description ; le reste tient dans une annotation :

    block: kind=pro slots=mon-08:30-12:00,mon-14:00-18:30

Meme syntaxe de creneaux que les objectifs (objectifs.py). Contrat : test_semaine.py.
"""

import copy
import json
import re
import uuid as _uuid

import objectifs
from objectifs import ErreurFiche

PREFIXE = "block:"
TAG = "timeblock"
GENRES = ("pro", "perso")
CLES = ("kind", "slots")

# Pas `someday` (9999) : l'export du fork Windows echoue alors en entier.
SOMMEIL = "20991231T000000Z"

# `status:pending` exclut les taches endormies : il faut les demander.
FILTRE = '"((+goal status:pending) or (+timeblock status:waiting))"'


def ecrire_annotation(bloc):
    texte = "%s kind=%s" % (PREFIXE, bloc["genre"])
    if bloc.get("creneaux"):
        texte += " slots=" + objectifs.ecrire_creneaux(bloc["creneaux"])
    return texte


def lire_annotation(texte):
    brut = objectifs.lire_jetons(texte, PREFIXE, CLES)
    if brut.get("kind") not in GENRES:
        raise ErreurFiche("genre absent ou inconnu : %r" % brut.get("kind"))
    return {"genre": brut["kind"],
            "creneaux": objectifs.lire_creneaux(brut["slots"]) if "slots" in brut else []}


def est_bloc(tache):
    return TAG in (tache.get("tags") or [])


def lire_bloc(tache):
    bloc = {"uuid": tache.get("uuid"), "nom": tache.get("description")}
    bloc.update(lire_annotation(objectifs.derniere_annotation(tache, PREFIXE)))
    return bloc


def valider_bloc(bloc):
    erreurs = []
    if not (bloc.get("nom") or "").strip():
        erreurs.append("Le nom du bloc est vide.")
    if bloc.get("genre") not in GENRES:
        erreurs.append("Genre inconnu : %r." % (bloc.get("genre"),))
    return erreurs + objectifs.valider_creneaux(bloc.get("creneaux"))


def tache_pour_import(existante, bloc, maintenant):
    if existante is None:
        tache = {"uuid": str(_uuid.uuid4()), "status": "pending", "entry": maintenant,
                 "tags": [TAG]}
    else:
        tache = copy.deepcopy(existante)
        tache.pop("id", None)
        tache.pop("urgency", None)
    tache["wait"] = SOMMEIL
    tache["description"] = bloc["nom"].strip()
    tache["annotations"] = [
        a for a in (tache.get("annotations") or [])
        if not (a.get("description") or "").startswith(PREFIXE)
    ] + [{"entry": maintenant, "description": ecrire_annotation(bloc)}]
    return tache


def lire_semaine(taches):
    """Blocs et fiches d'objectif ; une annotation illisible est isolee."""
    blocs, fiches, illisibles = [], [], []
    # Du plus ancien au plus recent : les ecrans colorent les blocs dans cet ordre.
    for t in sorted(taches, key=lambda t: (t.get("entry") or "", t.get("uuid") or "")):
        try:
            if est_bloc(t):
                blocs.append(lire_bloc(t))
            elif objectifs.est_objectif(t):
                fiches.append(objectifs.lire_fiche(t))
        except ErreurFiche as e:
            illisibles.append({"uuid": t.get("uuid"), "nom": t.get("description"),
                               "erreur": str(e)})
    return {"blocs": blocs, "objectifs": fiches, "illisibles": illisibles}


# --- premiere semaine proposee --------------------------------------------------

_JOURS = dict(zip(("Monday", "Tuesday", "Wednesday", "Thursday", "Friday",
                   "Saturday", "Sunday"), objectifs.JOURS))
_NOMS = {"pro": "Travail", "perso": "Temps perso"}
_PLAGE_RE = re.compile(r"^(\d{1,2}):(\d\d)-(\d{1,2}):(\d\d)$")


def modele(chemin):
    """Blocs proposes depuis la grille du planificateur (`timeSlots`), sans le
    sommeil. [] si elle manque ou ne se lit pas : ce n'est qu'une aide."""
    try:
        with open(chemin, encoding="utf-8") as f:
            grille = json.load(f)["timeSlots"]
        blocs = []
        for contexte, jours in grille.items():
            if contexte == "sleep":
                continue
            creneaux = []
            for nom, jour in _JOURS.items():
                for plage in jours.get(nom) or []:
                    m = _PLAGE_RE.match(plage)
                    if m:
                        h1, m1, h2, m2 = m.groups()
                        creneaux.append({"jour": jour, "debut": "%02d:%s" % (int(h1), m1),
                                         "fin": "%02d:%s" % (int(h2), m2)})
            bloc = {"nom": _NOMS.get(contexte, contexte.capitalize()),
                    "genre": "pro" if contexte == "pro" else "perso", "creneaux": creneaux}
            if creneaux and not valider_bloc(bloc):
                blocs.append(bloc)
        return blocs
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []
