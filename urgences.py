"""Urgence heritee des dependances, recalculee comme Taskwarrior (`urgency.inherit=on`).

Taskwarrior relit la base pour chaque tache bloquante : 4 s sur 5 pour 480 taches. On
exporte donc avec `rc.urgency.inherit=off`, et l'heritage se fait ici, sur un seul
export des taches ouvertes. Contrat et mesure : test_serveur_reactif.py.
"""

#: Toutes les taches qui peuvent transmettre leur urgence, en sommeil et modeles compris.
FILTRE_OUVERTES = 'status.not:completed status.not:deleted'

#: Ce que Taskwarrior ajoute pour classer une tache avant celles qu'elle bloque.
PAS = 0.01


def _depends(tache):
    brut = tache.get("depends") or []
    return brut.split(",") if isinstance(brut, str) else brut


def heriter(taches, ouvertes):
    """Remplace `urgency` sur `taches`, d'apres le graphe des `ouvertes`.

    Chaque tache bloquante prend max(la sienne, celles qu'elle bloque) + PAS. On part
    des taches qui ne bloquent rien et on remonte ; un cycle (que Taskwarrior refuse)
    garderait ses urgences propres.
    """
    urgence = {t["uuid"]: t.get("urgency") or 0 for t in ouvertes if "uuid" in t}
    bloquees_par = {u: [] for u in urgence}     # tache -> celles qui l'attendent
    amont = {}
    for t in ouvertes:
        if "uuid" not in t:
            continue
        amont[t["uuid"]] = [d for d in _depends(t) if d in urgence]
        for d in amont[t["uuid"]]:
            bloquees_par[d].append(t["uuid"])

    restantes = {u: len(s) for u, s in bloquees_par.items()}
    pretes = [u for u, n in restantes.items() if n == 0]
    while pretes:
        u = pretes.pop()
        if bloquees_par[u]:
            urgence[u] = max(urgence[u], *(urgence[s] for s in bloquees_par[u])) + PAS
        for d in amont[u]:
            restantes[d] -= 1
            if restantes[d] == 0:
                pretes.append(d)

    for t in taches:
        if t.get("uuid") in urgence:
            t["urgency"] = round(urgence[t["uuid"]], 5)
