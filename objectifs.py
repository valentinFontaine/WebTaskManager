"""Fiche d'un objectif : annotation `goal:` et tache Taskwarrior. Logique pure.

Un objectif est une tache +goal. Description, projet, scheduled (debut) et due
(fin) sont natifs ; nature, cible, tolerance et creneaux tiennent dans UNE
annotation ASCII reecrite en entier a chaque modification :

    goal: nature=frequency target=10 tolerance=20% slots=sat-13:00-17:00

Statut d'un objectif contre ses taches terminees : statut_objectif.

Contrats : test_objectifs.py, test_objectifs_statut.py (docs/objectifs.md,
docs/tags.md).
"""

import copy
import re
import uuid as _uuid
from datetime import datetime, timezone

PREFIXE = "goal:"
TAG = "goal"
NATURES = ("deliverable", "frequency", "time")
JOURS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
CLES = ("nature", "target", "tolerance", "slots")

_HEURE_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_CRENEAU_RE = re.compile(r"^([a-z]{3})-(\d\d:\d\d)-(\d\d:\d\d)$")
_ENTIER_RE = re.compile(r"^\d+$")
_MINUTES_RE = re.compile(r"^(\d+)min$")
_HEURES_RE = re.compile(r"^(\d+)h$")
_POURCENT_RE = re.compile(r"^(\d+)%$")


class ErreurFiche(Exception):
    pass


def _entier(valeur):
    return isinstance(valeur, int) and not isinstance(valeur, bool)


# --- annotation ---------------------------------------------------------------

def ecrire_creneaux(creneaux):
    return ",".join("%s-%s-%s" % (c["jour"], c["debut"], c["fin"]) for c in creneaux)


def ecrire_annotation(fiche):
    parties = [PREFIXE, "nature=%s" % fiche["nature"]]
    cible = fiche.get("cible")
    if cible is not None:
        if fiche["nature"] == "time":
            parties.append("target=%dmin" % cible)
        else:
            parties.append("target=%d" % cible)
    tolerance = fiche.get("tolerance")
    if tolerance is not None:
        parties.append("tolerance=%d%%" % tolerance)
    creneaux = fiche.get("creneaux") or []
    if creneaux:
        parties.append("slots=" + ecrire_creneaux(creneaux))
    return " ".join(parties)


def lire_creneaux(valeur):
    creneaux = []
    for morceau in valeur.split(","):
        m = _CRENEAU_RE.match(morceau)
        if not m or m.group(1) not in JOURS:
            raise ErreurFiche("creneau malforme : %r" % morceau)
        if not (_HEURE_RE.match(m.group(2)) and _HEURE_RE.match(m.group(3))):
            raise ErreurFiche("heure malformee dans le creneau : %r" % morceau)
        creneaux.append({"jour": m.group(1), "debut": m.group(2), "fin": m.group(3)})
    return creneaux


def lire_jetons(texte, prefixe, cles):
    """{cle: valeur} d'une annotation `prefixe cle=valeur ...` ; cles strictes."""
    if not isinstance(texte, str) or not texte.startswith(prefixe):
        raise ErreurFiche("annotation sans prefixe %r" % prefixe)
    brut = {}
    for jeton in texte[len(prefixe):].split():
        cle, sep, valeur = jeton.partition("=")
        if not sep or not valeur:
            raise ErreurFiche("jeton malforme : %r" % jeton)
        if cle not in cles:
            raise ErreurFiche("cle inconnue : %r" % cle)
        if cle in brut:
            raise ErreurFiche("cle en double : %r" % cle)
        brut[cle] = valeur
    return brut


def lire_annotation(texte):
    brut = lire_jetons(texte, PREFIXE, CLES)
    nature = brut.get("nature")
    if nature not in NATURES:
        raise ErreurFiche("nature absente ou inconnue : %r" % nature)

    cible = None
    if "target" in brut:
        v = brut["target"]
        if nature == "time":
            m = _MINUTES_RE.match(v)
            h = _HEURES_RE.match(v)
            if m:
                cible = int(m.group(1))
            elif h:
                cible = int(h.group(1)) * 60
            else:
                raise ErreurFiche("target de temps malforme : %r" % v)
        elif _ENTIER_RE.match(v):
            cible = int(v)
        else:
            raise ErreurFiche("target malforme : %r" % v)

    tolerance = None
    if "tolerance" in brut:
        m = _POURCENT_RE.match(brut["tolerance"])
        if not m:
            raise ErreurFiche("tolerance malformee : %r" % brut["tolerance"])
        tolerance = int(m.group(1))

    creneaux = lire_creneaux(brut["slots"]) if "slots" in brut else []
    return {"nature": nature, "cible": cible, "tolerance": tolerance,
            "creneaux": creneaux}


# --- validation ---------------------------------------------------------------

# Un tag Taskwarrior : ni espace, ni signe, ni virgule ; il commence par une lettre.
_TAG_RE = re.compile(r"[^\W\d_]\w*")


def valider_fiche(fiche):
    erreurs = []
    if not (fiche.get("phrase") or "").strip():
        erreurs.append("La phrase de l'objectif est vide.")
    if not (fiche.get("projet") or "").strip():
        erreurs.append("Le projet est vide.")
    debut, fin = fiche.get("debut"), fiche.get("fin")
    if not debut:
        erreurs.append("Le debut est absent.")
    if not fin:
        erreurs.append("La fin est absente.")
    if debut and fin and debut >= fin:
        erreurs.append("Le debut doit preceder la fin.")

    nature = fiche.get("nature")
    cible, tolerance = fiche.get("cible"), fiche.get("tolerance")
    if nature not in NATURES:
        erreurs.append("Nature inconnue : %r." % (nature,))
    elif nature == "deliverable":
        if cible is not None:
            erreurs.append("Un livrable n'a pas de cible.")
        if tolerance is not None:
            erreurs.append("Un livrable n'a pas de tolerance.")
    else:
        if not _entier(cible) or cible <= 0:
            erreurs.append("La cible doit etre un entier strictement positif.")
        if not _entier(tolerance) or not 1 <= tolerance <= 99:
            erreurs.append("La tolerance doit etre un entier entre 1 et 99 (%).")

    for tag in fiche.get("tags") or []:
        if not isinstance(tag, str) or not _TAG_RE.fullmatch(tag):
            erreurs.append("Tag invalide : %r (une lettre, puis lettres, chiffres ou _)." % (tag,))

    return erreurs + valider_creneaux(fiche.get("creneaux"))


def valider_creneaux(creneaux):
    erreurs, valides = [], []
    for c in creneaux or []:
        if (c.get("jour") not in JOURS
                or not _HEURE_RE.match(c.get("debut") or "")
                or not _HEURE_RE.match(c.get("fin") or "")):
            erreurs.append("Creneau malforme : %r." % (c,))
        elif c["debut"] >= c["fin"]:
            erreurs.append("Creneau %s : le debut doit preceder la fin." % c["jour"])
        else:
            valides.append(c)
    for i, a in enumerate(valides):
        for b in valides[i + 1:]:
            if a["jour"] == b["jour"] and a["debut"] < b["fin"] and b["debut"] < a["fin"]:
                erreurs.append("Creneaux qui se chevauchent le meme jour (%s)." % a["jour"])
    return erreurs


# --- tache Taskwarrior ----------------------------------------------------------

def est_objectif(tache):
    return TAG in (tache.get("tags") or [])


def derniere_annotation(tache, prefixe):
    annotations = [a for a in (tache.get("annotations") or [])
                   if (a.get("description") or "").startswith(prefixe)]
    if not annotations:
        raise ErreurFiche("aucune annotation %r" % prefixe)
    # A egalite de date (entry est a la seconde), la derniere ajoutee fait foi.
    return max(reversed(annotations), key=lambda a: a.get("entry") or "")["description"]


def lire_fiche(tache):
    annotation = derniere_annotation(tache, PREFIXE)
    fiche = {
        "uuid": tache.get("uuid"),
        "phrase": tache.get("description"),
        "projet": tache.get("project"),
        "debut": tache.get("scheduled"),
        "fin": tache.get("due"),
        "tags": [t for t in (tache.get("tags") or []) if t != TAG],
    }
    fiche.update(lire_annotation(annotation))
    return fiche


def tache_pour_import(existante, fiche, maintenant, uuid=None):
    erreurs = valider_fiche(fiche)
    if erreurs:
        raise ErreurFiche(" ".join(erreurs))
    if existante is None:
        tache = {
            "uuid": uuid or str(_uuid.uuid4()),
            "status": "pending",
            "entry": maintenant,
            "tags": [TAG],
            "annotations": [],
        }
    else:
        tache = copy.deepcopy(existante)
        tache.pop("id", None)
        tache.pop("urgency", None)
        tags = tache.setdefault("tags", [])
        if TAG not in tags:
            tags.append(TAG)
    if fiche.get("tags") is not None:
        tache["tags"] = [TAG] + [t for t in dict.fromkeys(fiche["tags"]) if t != TAG]
    tache["description"] = fiche["phrase"]
    tache["project"] = fiche["projet"]
    tache["scheduled"] = fiche["debut"]
    tache["due"] = fiche["fin"]
    tache["annotations"] = [
        a for a in (tache.get("annotations") or [])
        if not (a.get("description") or "").startswith(PREFIXE)
    ] + [{"entry": maintenant, "description": ecrire_annotation(fiche)}]
    return tache


# --- statut -----------------------------------------------------------------------

_DUREE_RE = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")


def _date(texte):
    return datetime.strptime(texte, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)


def _minutes(duree):
    """Duree ISO 8601 de Taskwarrior (PT1H30M, P1D...) en minutes, ou None."""
    m = _DUREE_RE.match(duree or "")
    if not m or duree in ("P", "PT") or duree.endswith("T"):
        return None
    j, h, mi, s = (int(x or 0) for x in m.groups())
    return j * 1440 + h * 60 + mi + s / 60


def _dans_le_projet(projet, racine):
    return bool(projet) and (projet == racine or projet.startswith(racine + "."))


def statut_objectif(fiche, taches, maintenant):
    nature, cible = fiche["nature"], fiche.get("cible")
    if nature == "deliverable":
        return {"statut": "non_calcule", "realise": None, "attendu": None,
                "cible": None, "sans_duree": 0}

    debut, fin, now = _date(fiche["debut"]), _date(fiche["fin"]), _date(maintenant)
    borne = min(fin, now)
    realise, sans_duree = 0, 0
    for t in taches:
        if (t.get("status") != "completed" or TAG in (t.get("tags") or [])
                or not _dans_le_projet(t.get("project"), fiche["projet"])
                or not t.get("end")):
            continue
        end = _date(t["end"])
        if not (debut <= end <= fin and end <= now):
            continue
        if nature == "frequency":
            realise += 1
        else:
            minutes = _minutes(t.get("estTime"))
            if minutes is None:
                sans_duree += 1
            else:
                realise += minutes
    if realise == int(realise):
        realise = int(realise)

    part = (borne - debut).total_seconds() / (fin - debut).total_seconds()
    attendu = cible * max(0.0, min(1.0, part))

    if now < debut:
        statut = "non_commence"
    elif now > fin:
        statut = "atteint" if realise >= cible else "non_atteint"
    elif realise >= attendu:
        statut = "a_l_heure"
    elif realise * 100 >= attendu * (100 - fiche["tolerance"]):
        statut = "a_risque"
    else:
        statut = "en_retard"
    return {"statut": statut, "realise": realise, "attendu": attendu,
            "cible": cible, "sans_duree": sans_duree}


def prochaine_tache(fiche, taches, maintenant):
    """Prochaine tache de l'objectif (contrat test_objectifs_prochaine.py) :
    planifiee echue la plus ancienne, sinon la plus urgente. Pas le solveur.
    Rend la tache entiere (copie), avec au moins uuid, id, description, project,
    scheduled, due et urgency (None si absentes)."""
    en_attente = {t.get("uuid") for t in taches if t.get("status") == "pending"}
    candidates = [
        t for t in taches
        if t.get("status") == "pending"
        and TAG not in (t.get("tags") or [])
        and _dans_le_projet(t.get("project"), fiche["projet"])
        and not (t.get("wait") and t["wait"] > maintenant)
        and not any(d in en_attente for d in (t.get("depends") or []))
    ]
    if not candidates:
        return None
    # Dates Taskwarrior UTC de meme format : l'ordre lexical est l'ordre du temps.
    echues = [t for t in candidates if t.get("scheduled") and t["scheduled"] <= maintenant]
    if echues:
        choix = min(echues, key=lambda t: (t["scheduled"], -(t.get("urgency") or 0)))
    else:
        choix = max(candidates, key=lambda t: t.get("urgency") or 0)
    retour = dict(choix)
    for cle in ("uuid", "id", "description", "project", "scheduled", "due", "urgency"):
        retour.setdefault(cle, None)
    return retour


def taches_livrable(fiche, terminees, en_attente):
    """Constat pour la barre d'un livrable (pas un statut) : terminées du
    sous-arbre dans [debut, fin], restantes = en attente du sous-arbre."""
    def compte(taches):
        return [t for t in taches
                if TAG not in (t.get("tags") or [])
                and _dans_le_projet(t.get("project"), fiche["projet"])]

    debut, fin = _date(fiche["debut"]), _date(fiche["fin"])
    faites = [t for t in compte(terminees)
              if t.get("status") == "completed" and t.get("end")
              and debut <= _date(t["end"]) <= fin]
    restantes = [t for t in compte(en_attente) if t.get("status") == "pending"]
    return {"terminees": len(faites), "restantes": len(restantes)}


def charge_restante(fiche, en_attente):
    """Travail estime restant dans le sous-arbre : la semaine type le rapporte aux
    semaines qui restent. Les taches sans duree sont comptees a part."""
    minutes, sans_duree = 0, 0
    for t in en_attente:
        if (t.get("status") != "pending" or TAG in (t.get("tags") or [])
                or not _dans_le_projet(t.get("project"), fiche["projet"])):
            continue
        duree = _minutes(t.get("estTime"))
        if duree is None:
            sans_duree += 1
        else:
            minutes += duree
    return {"minutes": round(minutes), "sans_duree": sans_duree}
