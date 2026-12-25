"""
Vue d'ensemble des projets : reste a faire, chemin critique, qui a la main,
ce qui bloque. Fonctions pures, sans Taskwarrior ni reseau.

Contrat et regles de calcul : test_vue_ensemble.py. Les dates sont « au plus
tot » : tout demarre maintenant, sans conges ni charge de travail. Ce n'est pas
un planning (le planificateur s'en charge), c'est la borne en dessous de
laquelle aucun planning ne peut descendre.
"""

import re
from collections import deque
from datetime import datetime, timedelta, timezone

HEURES_PAR_JOUR_OUVRE = 6
JOUR = 86400
MAX_DEBLOQUENT = 8

_DUREE = re.compile(
    r"^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?"
    r"(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")
# Comme Taskwarrior : un mois vaut 30 jours, une annee 365.
_MINUTES = (525600, 43200, 10080, 1440, 60, 1, 1 / 60)

# Libelles des porteurs connus ; un nouveau tag de docs/tags.md en recoit un
# deduit de son nom.
_LIBELLES = {
    "fournisseur": "Fournisseur", "serviceAchat": "Achats", "serviceBE": "Bureau d'études",
    "serviceMethode": "Méthodes", "serviceUsinage": "Usinage", "serviceProjet": "Service projet",
    "serviceProd": "Production", "equipeCPQ": "Équipe CPQ",
}


def duree_minutes(texte):
    m = _DUREE.match(texte or "")
    if not m or not any(m.groups()):
        return None
    return sum(int(v) * k for v, k in zip(m.groups(), _MINUTES) if v)


def tags_qui_de_la_doc(markdown):
    """Tags de la section « Qui fait l'action » de docs/tags.md, dans l'ordre."""
    tags, dedans = [], False
    for ligne in markdown.splitlines():
        if ligne.startswith("#"):
            dedans = "Qui fait l'action" in ligne
        elif dedans and ligne.startswith("|"):
            tags += re.findall(r"`\+(\w+)`", ligne.split("|")[1])
    return tuple(tags)


def _libelle(tag):
    if tag in _LIBELLES:
        return _LIBELLES[tag]
    mots = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", tag)
    return mots[:1].upper() + mots[1:]


def _porteur(tache, tags_qui):
    tags = tache.get("tags") or []
    if "external" not in tags:
        return "moi", "Moi"
    for tag in tags_qui:
        if tag in tags:
            return ("fournisseur" if tag == "fournisseur" else "interne"), _libelle(tag)
    return "inconnu", "À préciser"


def _instant(texte):
    try:
        return datetime.strptime(texte or "", "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _dans(projet, racine):
    p, r = (projet or "").lower(), racine.lower()
    return p == r or p.startswith(r + ".")


def _depends(tache):
    brut = tache.get("depends") or []
    return brut.split(",") if isinstance(brut, str) else list(brut)


class _Calcul:
    """Dates au plus tot de toutes les taches, en jours depuis `maintenant`."""

    def __init__(self, taches, maintenant, essai, tags_qui):
        self.maintenant, self.essai, self.tags_qui = maintenant, essai, tags_qui
        # Ni les objectifs, ni les blocs de la semaine type (semaine.py) ne sont du travail.
        self.taches = {t["uuid"]: t for t in taches
                       if not {"goal", "timeblock"} & set(t.get("tags") or [])}
        # Une dependance absente de l'export est terminee : elle ne retient rien.
        self.amont = {i: [d for d in dict.fromkeys(_depends(t)) if d in self.taches]
                      for i, t in self.taches.items()}
        self.aval = {i: [] for i in self.taches}
        for i, deps in self.amont.items():
            for d in deps:
                self.aval[d].append(i)
        self.debut, self.fin, self.precedent, self.pret = {}, {}, {}, {}
        self._ordonner()

    def _ordonner(self):
        restant = {i: len(d) for i, d in self.amont.items()}
        file = deque(i for i, n in restant.items() if not n)
        while file:
            i = file.popleft()
            self._dater(i)
            for s in self.aval[i]:
                restant[s] -= 1
                if not restant[s]:
                    file.append(s)
        # Ce qui reste est dans un cycle, ou derriere : aucune date possible.

    def _dater(self, i):
        precedent = max(self.amont[i], key=lambda d: self.fin[d], default=None)
        pret = debut = self.fin[precedent] if precedent else 0
        rendez_vous = self.rendez_vous(i)
        if rendez_vous:
            impose = (rendez_vous - self.maintenant).total_seconds() / JOUR
            if impose > pret:
                debut, precedent = impose, None
        self.pret[i], self.debut[i], self.precedent[i] = pret, debut, precedent
        self.fin[i] = debut + self.jours(i)

    def rendez_vous(self, i):
        t = self.taches[i]
        return _instant(t.get("scheduled")) if "fixed" in (t.get("tags") or []) else None

    def jours(self, i):
        if i in self.essai:
            return self.essai[i]
        t = self.taches[i]
        minutes = duree_minutes(t.get("estTime")) or 0
        if "external" not in (t.get("tags") or []):
            return minutes / 60 / HEURES_PAR_JOUR_OUVRE * 7 / 5
        lancee = _instant(t.get("start"))
        ecoule = (self.maintenant - lancee).total_seconds() / JOUR if lancee else 0
        return max(0, minutes / 1440 - max(0, ecoule))

    def date(self, jours):
        instant = self.maintenant + timedelta(days=min(jours, 1_000_000))
        return instant.astimezone().date()

    def chaine(self, i, exclues=()):
        etapes = []
        while i and i not in exclues:
            etapes.append(i)
            i = self.precedent[i]
        return etapes[::-1]

    def derriere(self, i):
        """Nombre de taches qui attendent celle-ci, directement ou non."""
        vues, pile = {i}, [i]
        while pile:
            for s in self.aval[pile.pop()]:
                if s not in vues:
                    vues.add(s)
                    pile.append(s)
        return len(vues) - 1

    def decrire(self, i):
        t = self.taches[i]
        genre, qui = _porteur(t, self.tags_qui)
        return {"uuid": i, "id": t.get("id"), "description": t.get("description", ""),
                "project": t.get("project") or "", "genre": genre, "qui": qui}

    def etape(self, i):
        return {**self.decrire(i),
                "jours": round(self.jours(i), 3),
                "debut": round(self.debut[i], 3), "fin": round(self.fin[i], 3),
                "date_debut": self.date(self.debut[i]).isoformat(),
                "date_fin": self.date(self.fin[i]).isoformat(),
                "sans_duree": duree_minutes(self.taches[i].get("estTime")) is None,
                "essai": i in self.essai}


def _branches(c, critique):
    """Chaines qui rejoignent le chemin critique, de la plus tendue a la plus large."""
    vues = set(critique)
    entrees = sorted(((c.debut[e] - c.fin[d], d, e)
                      for e in critique for d in c.amont[e] if d not in vues),
                     key=lambda x: x[0])
    branches = []
    for marge, d, e in entrees:
        etapes = c.chaine(d, vues)
        if not etapes:
            continue
        vues.update(etapes)
        branches.append({"marge": round(marge, 3), "vers": e,
                         "vers_description": c.taches[e].get("description", ""),
                         "etapes": [c.etape(i) for i in etapes]})
    return branches


def _intenable(c, i, aujourd_hui):
    """Date a venir que l'enchainement des dependances ne permet pas de tenir."""
    if i not in c.fin:
        return None
    rendez_vous = c.rendez_vous(i)
    voulue = rendez_vous or _instant(c.taches[i].get("due"))
    if not voulue:
        return None
    voulue = voulue.astimezone().date()
    possible = c.date(c.pret[i] if rendez_vous else c.fin[i])
    if voulue < aujourd_hui or possible <= voulue:
        return None
    return {**c.decrire(i), "date_voulue": voulue.isoformat(),
            "date_possible": possible.isoformat(), "retard": (possible - voulue).days}


def _lignes_de(projet, projets):
    """Lignes (nom, direct) du tableau des projets auxquelles une tache compte."""
    if not projets:
        return [(projet.split(".")[0], False)]
    if len(projets) > 1:
        return [(r, False) for r in projets if _dans(projet, r)]
    racine = projets[0]
    if projet.lower() == racine.lower():
        return [(racine, True)]
    return [(".".join(projet.split(".")[:racine.count(".") + 2]), False)]


def _bilan(c, ids, aujourd_hui):
    b = {"restantes": len(ids), "heures": 0, "sans_duree": 0, "datees": 0, "depassees": 0}
    for i in ids:
        t = c.taches[i]
        tags = t.get("tags") or []
        minutes = duree_minutes(t.get("estTime"))
        if minutes is None:
            b["sans_duree"] += "shopping" not in tags
        elif "external" not in tags:
            b["heures"] += minutes / 60
        due = _instant(t.get("due"))
        if due:
            b["datees"] += 1
            b["depassees"] += due.astimezone().date() < aujourd_hui
    b["heures"] = round(b["heures"], 2)
    return b


def _tableau_projets(c, perimetre, faites, projets, aujourd_hui):
    lignes = {}

    def ligne(nom, direct):
        return lignes.setdefault(nom.lower(),
                                 {"nom": nom, "direct": direct, "ids": [], "faites": 0})

    for i in perimetre:
        for nom, direct in _lignes_de(c.taches[i].get("project") or "", projets):
            ligne(nom, direct)["ids"].append(i)
    for t in faites:
        for nom, direct in _lignes_de(t.get("project") or "", projets):
            ligne(nom, direct)["faites"] += 1

    tableau = []
    for l in lignes.values():
        # Un projet fini ne se montre que si on l'a choisi parmi d'autres.
        if not l["ids"] and len(projets) < 2:
            continue
        fin = max((c.fin[i] for i in l["ids"] if i in c.fin), default=None)
        tableau.append({"nom": l["nom"], "direct": l["direct"], "faites": l["faites"],
                        **_bilan(c, l["ids"], aujourd_hui),
                        "date_fin": c.date(fin).isoformat() if fin is not None else None})
    return sorted(tableau, key=lambda p: (-p["restantes"], p["nom"].lower()))


def construire_vue(taches, terminees, maintenant, projets=(), cible=None, essai=None,
                   visibles=None, tags_qui=()):
    projets = list(dict.fromkeys(projets))
    c = _Calcul(taches, maintenant, essai or {}, tags_qui)
    aujourd_hui = maintenant.astimezone().date()

    def retenu(t):
        return not projets or any(_dans(t.get("project"), r) for r in projets)

    perimetre = [i for i, t in c.taches.items()
                 if retenu(t) and (visibles is None or i in visibles)]
    faites = [t for t in terminees if retenu(t) and "goal" not in (t.get("tags") or [])]

    cibles = sorted((i for i in perimetre if i in c.fin),
                    key=lambda i: (-c.fin[i], c.taches[i].get("description", "")))
    if cible not in c.fin:
        cible = cibles[0] if cibles else None
    critique = c.chaine(cible)
    sur_critique = set(critique)

    intenables = sorted(filter(None, (_intenable(c, i, aujourd_hui) for i in perimetre)),
                        key=lambda x: (x["date_voulue"], -x["retard"]))

    en_main, debloquent = [], []
    for i in perimetre:
        t = c.taches[i]
        if t.get("status") == "waiting" or i not in c.fin:
            continue
        a_moi = _porteur(t, tags_qui)[0] == "moi"
        commencee = bool(t.get("start"))
        if commencee or (not a_moi and not c.amont[i]):
            en_main.append({**c.etape(i), "critique": i in sur_critique, "commencee": commencee})
        if a_moi and not c.amont[i]:
            nombre = c.derriere(i)
            if nombre:
                debloquent.append({**c.decrire(i), "nombre": nombre,
                                   "critique": i in sur_critique,
                                   "minutes": duree_minutes(t.get("estTime"))})
    en_main.sort(key=lambda x: (not x["critique"], -x["jours"], x["description"]))
    debloquent.sort(key=lambda x: (-x["nombre"], x["minutes"] or 0, x["description"]))

    detail_cible = None
    if cible:
        due = _instant(c.taches[cible].get("due"))
        detail_cible = {**c.etape(cible),
                        "due": due.astimezone().date().isoformat() if due else None}

    return {
        "date": aujourd_hui.isoformat(),
        "indicateurs": {**_bilan(c, perimetre, aujourd_hui), "faites": len(faites),
                        "intenables": len(intenables)},
        "projets": _tableau_projets(c, perimetre, faites, projets, aujourd_hui),
        "cible": detail_cible,
        "cibles": [{"uuid": i, "description": c.taches[i].get("description", ""),
                    "project": c.taches[i].get("project") or "",
                    "date_fin": c.date(c.fin[i]).isoformat(), "finale": not c.aval[i]}
                   for i in cibles],
        "critique": [c.etape(i) for i in critique],
        "branches": _branches(c, critique),
        "en_main": en_main,
        "debloquent": debloquent[:MAX_DEBLOQUENT],
        "intenables": intenables,
        "non_ordonnees": len(c.taches) - len(c.fin),
    }
