# Tags fonctionnels — référence

Un tag est **fonctionnel** quand le code (WebTaskManager ou TaskWarriorPlanner) ou le
`taskrc` lui donne un sens. Règle (AGENTS.md §6) : ces tags sont **en anglais**, et un
nouveau tag est documenté ici avant d'être lu par le code.

Les autres tags (personnes, services, thèmes) sont descriptifs : voir « Tags descriptifs ».

## Planificateur (TaskWarriorPlanner, `planif/modele.py`, enum `Marqueur`)

| Tag | Sens | Effet |
|---|---|---|
| `+external` | la tâche n'est pas réalisée par moi (fournisseur, autre service) | hors contrainte de non-chevauchement ; `estTime` est un **délai calendaire**, pas du travail. Combiner avec un tag libre pour dire qui : `+external +serviceAchat` |
| `+nosplit` | un seul bloc, pas de fractionnement | diagnostic si plus long que le plus grand créneau disponible |
| `+fixed` | début imposé : le `scheduled` courant est un fait | le planificateur ne le déplace pas. Posé par WebTaskManager quand on déplace un bloc dans le calendrier (`POST /api/task/{uuid}/figer`) et par l'import des réunions |
| `+asap` | exception au « au plus tard » | traité par une échéance artificielle proche |
| `+meeting` | réunion, importée de l'agenda ou saisie à la main | importée de l'agenda Outlook (`agendas.py`) : `+meeting +fixed` avec `scheduled` et l'UDA `agendaId` ; date, durée, titre, suppression et ces deux tags se changent alors dans Outlook seulement. Saisie sans `scheduled` : à planifier plus tard |

Détail du modèle : `TaskWarriorPlanner/openspec/changes/ordonnanceur-par-contraintes/design.md`
(rédigé avant le renommage : il emploie encore `fige`, `externe`, `insecable`).

## Découpage des tâches (2026-10-07, `POST /api/task/{uuid}/split`, `decoupage.py`)

| Tag | Sens |
|---|---|
| `+milestone` | jalon de fin d'une tâche découpée : dépend de ses sous-tâches, ses successeurs dépendent de lui. Son `estTime` d'origine est remplacé par `30min` symbolique (décision du 2026-10-07) : le planificateur n'a pas à connaître ce tag. Fermé automatiquement par `POST /api/task/{id}/done` quand sa dernière sous-tâche se termine (pas par `task done` en ligne de commande). Voir NOTES.md |

## Objectifs (2026-12-18, `objectifs.py`, conception : `docs/objectifs.md`)

| Tag | Sens |
|---|---|
| `+goal` | la tâche **est** un objectif, pas une action à faire : `description` = la phrase d'engagement, `project` = la racine dont tout le sous-arbre compte, `scheduled` = début, `due` = fin. Le reste de la fiche tient dans **une seule** annotation ASCII réécrite en entier, `goal: nature=frequency target=10 tolerance=20% slots=sat-13:00-17:00` (format : `objectifs.py`). Le planificateur doit l'ignorer : ce n'est pas du travail |
| `+timeblock` | la tâche **est** un bloc de la semaine type (Travail, Temps perso…), pas une action : `description` = son nom, le reste dans une annotation ASCII réécrite en entier, `block: kind=pro slots=mon-08:30-12:00,…` (`kind` : `pro` ou `perso` ; format : `semaine.py`). **Endormie** jusqu'au 31/12/2099 (`wait`), donc absente des listes et du planificateur, qui ne lisent que les tâches en attente. Ne pas remplacer cette date par `someday` : le fork Windows ne sait plus exporter la base ensuite |
| `+review` | la tâche **est** la revue hebdomadaire (`recur:weekly`, due le lundi, sans `until` ; cf. `docs/objectifs.md`). **Lu par le code** : l'accueil (`accueil.js`) affiche le bandeau « Revue hebdo à faire » tant qu'une tâche `+review` en attente, hors sommeil, a son échéance passée (`due` ≤ maintenant), quel que soit le contexte de la barre ; plusieurs en attente : leur nombre est affiché. La page `revue.html` les clôt toutes ensemble (`revue.py`) |

## Suivi des tiers (aucun code ne les lit encore)

| Tag | Sens |
|---|---|
| `+delegation` | l'action que je dois faire pour lancer un tiers : mail aux achats pour passer commande, expliquer les plans de détail à X… |
| `+monitoring` | surveiller ce qu'un tiers doit rendre : « l'inverse » de `+delegation` |

Stratégie de planification `+delegation` → `+monitoring` : à concevoir (NOTES.md, « Plus tard »).

## Urgence (`taskrc`)

| Tag | Réglage |
|---|---|
| `+committed` | `urgency.user.tag.committed.coefficient=2` — engagement pris auprès de quelqu'un |
| `+quick` | `urgency.user.tag.quick.coefficient=2` — tâche rapide, à expédier |

## Contextes `pro` / `perso`

Ce ne sont pas des tags fonctionnels au sens du code : ce sont des **contextes** Taskwarrior,
définis dans le `taskrc` (`context.pro.read=+pro`, `context.perso.read=+perso`…). Leurs noms
restent en français (compréhensibles dans les deux langues, et les renommer touche le `taskrc`
des trois pairs). WebTaskManager lit la liste des contextes dans le `taskrc` et ne les nomme pas.
TaskWarriorPlanner les nomme en dur (`planif/config.py` : `CONTEXTES_RETENUS`, `BLOC_MIN_DEFAUT`,
marge ; `planif/tampon.py` : repli sur `pro`).

## Tags descriptifs (liste de saisie)

Aucun code ne les lit, sauf ceux de « Qui fait l'action » (voir cette section). Ils sont listés ici pour qu'on les propose à la saisie : un tag de
cette page est **validé**. On peut toujours en taper un autre, il ne sera simplement pas
proposé. Règles de nommage : minuscules, camelCase pour les services (`serviceBE`), noms
propres en minuscules (`kevin`). Les tags créés depuis le 2026-10-06 sont en anglais ; les
noms français déjà en usage (`devis`, `commande`…) restent tels quels.

Liste arrêtée le 2026-10-06 (inventaire de la prod : `docs/inventaire-tags.md`, non suivi).

### Nature de l'action

| Tag | Sens |
|---|---|
| `+phone` | appel ou message téléphonique |
| `+mail` | à faire par mail (y compris un sondage) |
| `+cao` | conception, modèle 3D, plan (pas de distinction plan / modèle) |
| `+coding` | programmation, outils informatiques, ordinateur |
| `+documentation` | instruction de travail, manuel, IOM, compte rendu, notes |
| `+sourcing` | consultation de fournisseurs, chiffrage de pièces |
| `+devis` | établir un devis ou une offre commerciale |
| `+learning` | formation, cours |
| `+support` | aider un collègue |
| `+administratif` | démarche administrative |
| `+imprevu` | tâche arrivée sans avoir été prévue |
| `+next` | natif Taskwarrior : `urgency.user.tag.next.coefficient` vaut 15 par défaut |

### Contexte pro (sur quoi je travaille, souvent sans action de ma part)

| Tag | Sens |
|---|---|
| `+affaire` | travail lié à une affaire |
| `+commande` | travail lié à une commande client |
| `+sav` | dossier de service après-vente |
| `+jde` | fait dans l'ERP JDE |

### Qui fait l'action (avec `+delegation`, `+monitoring` ou `+external`)

Lus par la Vue d'ensemble (`vue_ensemble.py`) : sur une tâche `+external`, le premier tag de ce
tableau dit qui a la main. Un tag ajouté au tableau est pris en compte sans toucher au code ; sans
aucun de ces tags, la tâche s'affiche « À préciser ».

| Tag | Sens |
|---|---|
| `+fournisseur` | un fournisseur (avec `+external` : c'est lui qui agit) |
| `+serviceAchat`, `+serviceBE`, `+serviceMethode`, `+serviceUsinage`, `+serviceProjet`, `+serviceProd`, `+equipeCPQ` | un service de l'entreprise |
| `+kevin`, `+russel`, `+christina` | une personne. L'UDA `assignee` n'est pas utilisée. |

### Perso

| Tag | Sens |
|---|---|
| `+habit` | routine récurrente (mobilité, repas…) |
| `+shopping` | à acheter : liste de courses, ni estimée ni planifiée. **Lu par le code** : exclu des compteurs « à trier » et « estimées non planifiées » de l'accueil (`accueil.js`) |
| `+biocoop` | à acheter dans ce magasin ; d'autres magasins pourront suivre le même modèle |
| `+home` | maison |
| `+bricolage` | bricolage et travaux (rénovation, chantier). Remplace `+travaux` (2026-10-11) |
| `+couture` | couture |
| `+finance` | impôts, argent, placements |
| `+health` | santé |
| `+holiday` | vacances, voyage, camping |
| `+asso` | vie associative (CA, animation) |
| `+tracage` | traçage de parcours pour des compétitions (ce n'est pas du sport) |
| `+transit` | changement de lieu. Plus tard, l'optimiseur pourra regrouper les actions par lieu et gérer les trajets : **pas à coder maintenant** |

### Sport

`+sport` est général et toujours couplé à une discipline : `+trail +running +sport`.

| Tag | Sens |
|---|---|
| `+sport` | toute séance |
| `+running` | course à pied ; `+road`, `+trail` pour le terrain |
| `+orienteering` | course d'orientation (le tag ; les projets `CO.*` restent) |
| `+strength` | renforcement, musculation |
| `+swimming` | natation |
| `+cycling` | vélo ; `+gravel`, `+mtb`, `+commute` (vélo en ville) |
| `+race` | compétition |
| `+intense` | séance intense. Futures règles de planification (pas deux fractionnés consécutifs, sortie longue à au moins deux jours d'un fractionné) : **pas à coder maintenant** |

## Historique des noms (renommage du 2026-10-06)

| Ancien | Nouveau |
|---|---|
| `fige` | `fixed` |
| `externe` | `external` |
| `insecable` | `nosplit` |
| `rapide` | `quick` |
| `commit` | fusionné dans `committed` |

Les identifiants internes français (clés `externe` / `fige` du plan JSON, régime `externe`,
classes CSS, route `/figer`) sont restés tels quels : ce ne sont pas des tags.
