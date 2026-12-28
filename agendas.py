"""Agenda Outlook -> taches Taskwarrior. Logique pure.

Une reunion est une tache +meeting +fixed +pro qui porte l'UDA `agendaId`. Chaque
element a UN proprietaire : l'agenda possede la date, la duree, le titre et
l'existence de la reunion ; Taskwarrior possede le reste (projet, tags ajoutes,
dependances, annotations), jamais reecrit ici.

La lecture d'Outlook est dans tools/lire-outlook.ps1. Contrat : test_agendas.py.
"""

import copy
import re
import uuid as _uuid
from datetime import datetime, timedelta

SOURCE = "outlook"
UDA = "agendaId"
TAGS = ("fixed", "meeting", "pro")
FENETRE = timedelta(weeks=4)          # au-dela, on ne cree pas ; on suit ce qui existe

# Toutes les reunions connues (meme closes ou supprimees), et les taches ouvertes
# pour nommer celles qui dependent d'une reunion annulee.
FILTRE = '"(%s.any: or status:pending or status:waiting)"' % UDA

_FORMAT = "%Y%m%dT%H%M%SZ"
_OUVERTES = ("pending", "waiting")
_ESPACE = _uuid.UUID("6f0f6d5e-6a55-4c1e-9d0c-3f1f5d3b8a10")   # ne jamais changer
_DUREE_RE = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")


def est_verrouillee(tache):
    """Vrai si un agenda possede la date, la duree et le titre de cette tache."""
    return bool(tache.get(UDA))


_LIBELLES = {"scheduled": "la date", "estTime": "la durée", "description": "le titre"}


def refus_de_modification(tache, voulue):
    """Message si `voulue` (la tache complete apres modification) touche a ce que
    l'agenda possede ; None si elle est permise. Une valeur renvoyee a l'identique passe."""
    if not est_verrouillee(tache):
        return None
    touches = []
    for cle, libelle in _LIBELLES.items():
        avant, apres = tache.get(cle) or None, voulue.get(cle) or None
        if avant != apres and not (cle == "estTime" and _duree(avant) is not None
                                   and _duree(avant) == _duree(apres)):
            touches.append(libelle)
    perdus = set(tache.get("tags") or []) - set(voulue.get("tags") or [])
    touches += ["le tag +" + t for t in ("fixed", "meeting") if t in perdus]
    return message_verrou(touches) if touches else None


def message_verrou(touches):
    return "Réunion de l'agenda Outlook : %s se change dans Outlook, pas ici." % (
        ", ".join(touches))


def _instant(texte):
    return datetime.strptime(texte, _FORMAT)


def _duree(texte):
    """timedelta d'une duree ISO de Taskwarrior ; None si absente ou illisible."""
    m = _DUREE_RE.match(texte or "")
    if not m:
        return None
    j, h, mn, s = (int(g or 0) for g in m.groups())
    return timedelta(days=j, hours=h, minutes=mn, seconds=s)


def identite(evenement):
    """Stable quand la reunion se deplace. None si une occurrence n'a pas de jour
    d'origine : l'identifiant d'Outlook est commun a toute la serie."""
    if not evenement.get("id"):
        return None
    base = "%s:%s" % (SOURCE, evenement["id"])
    if not evenement.get("recurrent"):
        return base
    return "%s:%s" % (base, evenement["origine"]) if evenement.get("origine") else None


def _occupe(evenement):
    """Provisoire occupe ; libre, refusee ou annulee n'occupe pas."""
    return (evenement.get("occupation") != 0 and evenement.get("reponse") != 4
            and evenement.get("reunion") not in (5, 7)
            and evenement["fin"] > evenement["debut"])


def _journee_entiere(evenement):
    return (evenement.get("journeeEntiere")
            or _instant(evenement["fin"]) - _instant(evenement["debut"]) >= timedelta(days=1))


def _titre(evenement):
    return " ".join((evenement.get("sujet") or "").split()) or "(sans titre)"


def _champs(evenement):
    minutes = int((_instant(evenement["fin"]) - _instant(evenement["debut"])).total_seconds() // 60)
    return {"description": _titre(evenement), "scheduled": evenement["debut"],
            "estTime": "PT%dM" % minutes}


def _copie(tache):
    return {k: copy.deepcopy(v) for k, v in tache.items()
            if k not in ("id", "urgency", "modified")}


def _aligner(tache, evenement):
    """(tache aux champs de l'agenda, champs qui differaient)."""
    alignee, differents = _copie(tache), []
    for cle, valeur in _champs(evenement).items():
        if cle == "estTime":
            egal = _duree(tache.get(cle)) == _duree(valeur)
        else:
            egal = tache.get(cle) == valeur
        if not egal:
            alignee[cle] = valeur
            differents.append(cle)
    tags = alignee.get("tags") or []
    manquants = [t for t in ("fixed", "meeting") if t not in tags]
    if manquants:
        alignee["tags"] = sorted(tags + manquants)
        differents.append("tags")
    return alignee, differents


def cumuler(anciens, nouveaux):
    """Changements pas encore vus, un par reunion. Une reunion close n'est pas une
    nouvelle ; deux deplacements de suite gardent la date de depart du premier."""
    cumul = {c["uuid"]: c for c in anciens}
    for c in nouveaux:
        if c["genre"] == "close":
            continue
        precedent = cumul.pop(c["uuid"], None)
        if precedent and precedent["genre"] == c["genre"] == "deplacee":
            c = dict(c, avant=precedent["avant"])
        cumul[c["uuid"]] = c
    return list(cumul.values())


def comparer(lecture, taches, maintenant):
    """Rend {importer, changements, signalements, provisoires}.

    `importer` : objets complets pour UN `task import`, donc tout ou rien. Une
    lecture douteuse (vide, incomplete) ne fait jamais disparaitre une reunion ;
    une annulation explicite, si. `provisoires` : uuid des reunions a venir encore
    provisoires ; pour l'affichage seulement, jamais ecrit dans Taskwarrior.
    """
    a_present = _instant(maintenant)
    importer, changements, signalements, provisoires = [], [], [], []

    def noter(genre, tache, **details):
        importer.append(tache)
        changements.append(dict({"genre": genre, "uuid": tache["uuid"],
                                 "titre": tache["description"],
                                 "debut": tache.get("scheduled")}, **details))

    def noter_provisoire(uuid, evenement):
        if evenement.get("occupation") == 1 or evenement.get("reponse") == 2:
            provisoires.append(uuid)

    presents, sans_identite = {}, 0
    for evenement in lecture["evenements"]:
        if evenement.get("blocTw"):
            continue
        cle = identite(evenement)
        if cle is None:
            sans_identite += 1
        elif cle not in presents or (_occupe(evenement) and not _occupe(presents[cle])):
            presents[cle] = evenement

    connues = {t[UDA]: t for t in taches if (t.get(UDA) or "").startswith(SOURCE + ":")}
    ouvertes = [t for t in taches if t.get("status") in _OUVERTES]
    douteuse = bool(lecture.get("erreurs") or sans_identite) or (
        not lecture["evenements"] and any(t in ouvertes for t in connues.values()))
    if douteuse:
        signalements.append({"genre": "lecture_douteuse",
                             "erreurs": (lecture.get("erreurs") or 0) + sans_identite})

    def retirer(tache):
        uuid = tache["uuid"]
        noter("annulee", dict(_copie(tache), status="deleted", end=maintenant),
              dependants=[t.get("description") for t in ouvertes
                          if uuid in (t.get("depends") or [])])

    for cle, evenement in presents.items():
        tache = connues.get(cle)
        ouverte = tache is not None and tache.get("status") in _OUVERTES
        fin = _instant(evenement["fin"])
        proche = fin > a_present and _instant(evenement["debut"]) < a_present + FENETRE
        retenue = _occupe(evenement)
        if retenue and _journee_entiere(evenement):
            retenue = False
            if proche:
                signalements.append({"genre": "journee_entiere", "titre": _titre(evenement),
                                     "debut": evenement["debut"], "fin": evenement["fin"]})
        if not retenue:
            if ouverte:
                retirer(tache)
        elif ouverte:
            alignee, differents = _aligner(tache, evenement)
            if fin > a_present:
                noter_provisoire(tache["uuid"], evenement)
            if fin <= a_present:
                noter("close", dict(alignee, status="completed", end=evenement["fin"]))
            elif "scheduled" in differents:
                noter("deplacee", alignee, avant=tache.get("scheduled"),
                      apres=alignee["scheduled"])
            elif differents:
                noter("modifiee", alignee, champs=differents)
        elif not proche:
            continue
        elif tache is None:
            nouvel_uuid = str(_uuid.uuid5(_ESPACE, cle))
            noter_provisoire(nouvel_uuid, evenement)
            noter("ajoutee", dict(_champs(evenement), uuid=nouvel_uuid,
                                  status="pending", entry=maintenant, tags=list(TAGS),
                                  **{UDA: cle}))
        elif tache.get("status") == "deleted":
            alignee, _ = _aligner(tache, evenement)
            alignee.pop("end", None)
            noter_provisoire(tache["uuid"], evenement)
            noter("ajoutee", dict(alignee, status="pending"))
        # Terminee a la main : on ne la recree pas.

    for cle, tache in connues.items():
        if cle in presents or tache.get("status") not in _OUVERTES:
            continue
        debut = tache.get("scheduled")
        fin = _instant(debut) + (_duree(tache.get("estTime")) or timedelta()) if debut else None
        if fin is not None and fin <= a_present:
            noter("close", dict(_copie(tache), status="completed", end=fin.strftime(_FORMAT)))
        elif not douteuse:
            retirer(tache)

    return {"importer": importer, "changements": changements, "signalements": signalements,
            "provisoires": provisoires}
