"""
Revue hebdomadaire : ce qui est fait, en retard, a trier, a venir, et les taches
+review a clore. Fonctions pures, sans Taskwarrior ni reseau.

Contrat et regles de calcul : test_revue.py.
"""

from datetime import timedelta

# Lecteur de dates Taskwarrior : None si absente ou illisible.
from vue_ensemble import _instant, duree_minutes

JOURS_FAITES = 7
JOURS_A_VENIR = 7


def _tags(tache):
    return tache.get("tags") or []


def _ordinaire(tache):
    return "goal" not in _tags(tache) and "review" not in _tags(tache)


def etat(en_attente, terminees, maintenant):
    """`maintenant` porte le fuseau local, qui fixe les jours."""
    aujourd_hui = maintenant.date()

    def jour(tache, champ):
        instant = _instant(tache.get(champ))
        return instant.astimezone(maintenant.tzinfo).date() if instant else None

    def echue(tache, champ):
        instant = _instant(tache.get(champ))
        return instant is not None and instant <= maintenant

    depuis = maintenant - timedelta(days=JOURS_FAITES)
    faites = sorted(
        (t for t in terminees
         if _ordinaire(t) and (fin := _instant(t.get("end"))) and fin >= depuis),
        key=lambda t: _instant(t["end"]), reverse=True)

    eveillees = [t for t in en_attente
                 if not ((wait := _instant(t.get("wait"))) and wait > maintenant)]
    ordinaires = [t for t in eveillees if _ordinaire(t)]

    en_retard = []
    for t in ordinaires:
        prevu, du = jour(t, "scheduled"), jour(t, "due")
        # Replanifiee a partir d'aujourd'hui : sortie du retard, echeance passee ou non.
        if prevu and prevu >= aujourd_hui:
            continue
        passees = [d for d in (prevu, du) if d and d < aujourd_hui]
        if passees:
            en_retard.append((min(passees), t))
    en_retard = [t for _, t in sorted(en_retard, key=lambda x: x[0])]

    a_trier = sorted(
        (t for t in ordinaires
         if not duree_minutes(t.get("estTime")) and "shopping" not in _tags(t)),
        key=lambda t: t.get("urgency") or 0, reverse=True)

    horizon = aujourd_hui + timedelta(days=JOURS_A_VENIR)
    semaine = sorted(
        (t for t in ordinaires
         if (prevu := jour(t, "scheduled")) and aujourd_hui <= prevu < horizon),
        key=lambda t: _instant(t["scheduled"]))

    revues = sorted((t for t in eveillees if "review" in _tags(t) and echue(t, "due")),
                    key=lambda t: _instant(t["due"]))

    return {"faites": faites, "en_retard": en_retard, "a_trier": a_trier, "semaine": semaine,
            "revues": revues, "peut_clore": bool(revues) and not en_retard and not a_trier}
