# Objectifs : conception

Statut : conception validée le 2026-12-18 ; lot 1 (fiche, liste, création, MCP) et statut fréquence/temps implémentés.
Ce document fixe le **pourquoi** et les **décisions**. Les tests feront office de spécification détaillée.

## Pourquoi

Voir en permanence ce à quoi on s'est engagé pour la période, et savoir si l'on est à l'heure.
Symptôme d'origine : à la revue annuelle, impossible de citer ses objectifs de l'année.

Constats qui orientent la conception :

- La planification est désagréable (elle oblige à renoncer) et on la fuit. L'optimisme ne se met pas à jour
  avec le temps passé (« encore 2 h », répété toute la journée).
- Le solveur (`../TaskWarriorPlanner`) n'est pas utilisé, faute de confiance. Une des causes est qu'il ne sait
  pas représenter une semaine entièrement dédiée à un projet. **Rien de ce qui suit ne doit en dépendre**,
  sauf le statut des livrables.
- La saisie assistée par Claude via le serveur MCP fonctionne bien. Elle doit rester **facultative** :
  tout doit pouvoir se faire depuis l'interface (limite de tokens).

Inspiration : Superfocus (Ali Abdaal), et le cycle trimestriel IDM au travail (swimlanes = une ligne par
objectif, une colonne par semaine). Le « coach » de Superfocus correspond ici à Claude + le MCP, pas à l'application.

## Ce qu'est un objectif

Une phrase d'engagement, avec une date de fin, pro ou perso. Le trimestre n'est qu'un **cadre de revue** :
chaque objectif porte sa propre date. On en vise 3 ou 4 côté pro.

### Trois natures

Chaque objectif se lit **à travers les tâches de son projet racine** (`SRMix.US` couvre `SRMix.US.achats`,
`SRMix.US.prod`, pas `SRMix.MRE.prod`). Les trois natures diffèrent seulement par ce qu'on y mesure :

| Nature | Exemple | Mesure | « En retard » |
|---|---|---|---|
| Livrable | Lancer la prod SRMix aux US | tâches restantes du projet | la dernière ne tient pas avant l'échéance (solveur) |
| Fréquence | 10 séances de course d'orientation | tâches terminées sur la période | compteur sous le prorata, tolérance déduite |
| Temps | grec, 15 min par jour | durée des tâches terminées | heures sous le prorata, tolérance déduite |

### Fiche

| Champ | Note |
|---|---|
| Phrase | l'engagement, formulé de façon mesurable |
| Nature | livrable, fréquence ou temps |
| Cible | **un seul chiffre**, qui est l'engagement ; le dépassement est du bonus |
| Début, fin | propres à l'objectif |
| Projet racine | tout le sous-arbre est concerné |
| Tags | tags libres de la tâche objectif (hors `+goal`) ; c'est par eux qu'un objectif appartient à un contexte (`+pro`, `+perso`…), comme toute tâche (décidé le 2026-12-22) |
| Délai de renouvellement | fréquence et temps uniquement (voir plus bas) |
| Tolérance | fixée à la création ; un objectif « tous les jours sans exception » est refusé |
| Créneaux | les créneaux exclusifs de la semaine type |

Stockage : **dans Taskwarrior**, sous forme de tâche portant le tag `+goal`. Elle est synchronisée avec les
autres pairs et lisible par le MCP sans rien ajouter. Le tag sera documenté dans `docs/tags.md` avant que
le code le lise (AGENTS.md §6). Représentation : voir « Décisions techniques ».

### Statut

- **Livrable** : *à l'heure* si le solveur termine la dernière tâche avant l'échéance, *à risque* si la marge
  passe sous une semaine, *hors délai* sinon. Tant que le solveur n'a pas été validé : **« non calculé »**,
  jamais un statut inventé.
- **Fréquence, temps** : réalisé contre prorata à date, avec la tolérance de l'objectif (décidé le
  2026-12-21, contrat `test_objectifs_statut.py`) :
  - attendu = cible × part écoulée de la période, linéaire ;
  - *à l'heure* si réalisé ≥ attendu, *à risque* si réalisé ≥ attendu × (1 − tolérance), *en retard* sinon ;
  - avant le début : *non commencé* ; après la fin : *atteint* si réalisé ≥ cible, *non atteint*
    sinon (la tolérance ne sert qu'en cours de route) ;
  - comptent les tâches terminées du sous-arbre du projet dont la date de fin tombe dans [début, fin] (la fin est posée à 23:59:59 locale du jour saisi : ce jour compte),
    la tâche `+goal` exclue ;
  - temps : on additionne l'`estTime` des tâches terminées, faute de temps réel saisi ; une tâche sans
    durée lisible compte 0 et est signalée.

### Renouvellement

Pas de récurrence calendaire Taskwarrior. Avec elle, un retard de 25 jours sur une tâche mensuelle ferait
naître la suivante une semaine plus tard. **La suivante naît N jours après la clôture de la précédente**
(« appeler mamy » 1 mois après l'avoir fait ; « grec » le lendemain).

Une occurrence imprévue (contacter Thomas sans que ce soit prévu) s'enregistre comme une tâche ajoutée déjà
terminée dans le projet de l'objectif.

### Fin d'un objectif

Atteint ou non, on fait un **bilan**. S'il n'est pas atteint, on choisit en revue : le marquer échoué (il
reste dans l'historique) et/ou le reconduire au trimestre suivant, en gardant la trace du report.

## Semaine type et créneaux

Chaque objectif réserve des **créneaux exclusifs** (samedi 13 h-17 h pour l'orientation, lundi 7 h-7 h 15 pour
le grec). Seules les tâches de l'objectif y vont. S'il n'y en a pas, le créneau reste vide.

Tout ce qui ne relève d'aucun objectif est placé dans ce qui reste (pas de tri forcé : les imprévus le
rendraient irréaliste ; à réévaluer à l'usage).

**Blocs.** Une semaine dédiée à un projet pro (semaine MOLE) remplace les créneaux de travail et laisse les
créneaux perso intacts. Vacances et déplacements : au cas par cas. Les blocs peuvent être posés en revue
trimestrielle, mais ils se décident surtout au dernier moment : **la revue hebdo doit pouvoir suspendre ou
déplacer des créneaux pour une semaine donnée.**

### L'écran (2026-12-25)

En haut de la page Objectifs (`semaine.js`), une grille du lundi au dimanche. On y pose deux choses :

- des **blocs** (Travail, Temps perso, Asso…), chacun compté en travail ou en perso : le temps dont on dispose.
  Un bloc est une tâche `+timeblock` endormie (`docs/tags.md`) ;
- les **créneaux des objectifs**, écrits dans leur fiche (`slots=`), les mêmes que dans le formulaire.

Tout s'enregistre aussitôt, avec « Annuler ». Si aucun bloc n'existe, la page propose les horaires de la
grille du planificateur (`timeSlots`). Le **calendrier** montre la même semaine en fond, dans toutes les
semaines ; un objectif n'y paraît qu'entre ses dates. Ce fond n'est pas un événement : rien n'est planifié.

**Est-ce réaliste ?** Le besoin par semaine est ce qui reste à faire divisé par les semaines restantes (une au
moins) : heures pour un objectif de temps, séances pour une fréquence (comptées à la durée moyenne de ses
créneaux, une heure sans créneau), `estTime` des tâches en attente pour un livrable. Le verdict compare ce qui
manque au temps libre **du même genre** : *tient*, *possible* (la place existe, il reste à poser les créneaux,
ou un créneau est mal placé), *impossible*. Le genre d'un objectif vient de son tag `pro`/`perso`, sinon de la
racine de son projet. Limites : ni les réunions, ni les vacances, ni le travail hors objectifs ne sont déduits.

Le solveur ne lit pas encore ces blocs : il garde sa propre grille.

## Les quatre moments

### Revue trimestrielle

On définit les objectifs, leur fiche et leurs créneaux. Deux voies, aussi complètes l'une que l'autre :

- un **formulaire** dans l'interface, suffisant à lui seul ;
- une **session Claude via le MCP**, qui interroge, rend l'objectif mesurable, décompose en sous-tâches
  estimées et propose les créneaux ; l'interface sert alors à relire et valider.

La décomposition est le principal remède à la sous-estimation : posée à froid, elle tombe à un facteur 2 de la
réalité, pas à un facteur 10. Claude y applique une liste des **tâches invisibles** : préparation et rangement,
achats, décisions de conception découvertes en route, attentes (séchage, horaires, bruit), apprentissage et
erreurs. Le rapport entre durée prévue et durée réelle sert ensuite à recaler les estimations, pas à les remplacer.

Les swimlanes IDM sont un **affichage** de ce plan, pas une saisie à part.

### Accueil

La page d'accueil (sur PC), servie à `/` depuis le 2026-12-22 (aussi à `/accueil.html`) ; la liste des tâches
est à `/index.html`. Au premier coup d'œil :

- une carte par objectif, **en haut** : phrase, statut (couleur), barre d'avancement, délai, **prochaine tâche** ;
- un champ d'**ajout rapide** de tâche, toujours visible ;
- les tâches prévues aujourd'hui, et le **nombre** de tâches à replanifier (lien vers le calendrier) ;
- le **nombre** de tâches à trier (la liste elle-même est l'écran de tri quotidien) ;
- un bandeau « revue hebdo à faire » tant qu'elle n'est pas faite.

Une bascule entre **contextes actifs** (par défaut) et **tout**.

Refonte du 2026-12-22, après le premier essai à la main (« pas du tout intuitive ») :

- toute tâche est affichée par la **TaskCard** commune (`task-card.js`), avec ses actions : ce qui change dans
  la carte change partout. `prochaine` porte donc la tâche entière dans `GET /api/goals` (une carte partielle
  effacerait les tags à l'enregistrement) ;
- état de l'objectif : barre réalisé / cible avec un **repère de l'attendu à date**, et le délai (« reste N
  jours »). Un livrable garde le statut « Non calculé » ; sa barre montre un constat, tâches terminées sur le
  total du sous-arbre (`taches` dans `GET /api/goals`), pas une promesse de date ;
- les glissées ne sont plus listées sur l'accueil : un compteur mène au calendrier, qui les montre en tête de
  colonne (« À replanifier (N) », contrat `tests/calendrier-replanifier.spec.js`). On les y replanifie comme
  une tâche jamais planifiée : cliquer la carte, puis glisser sur un créneau.

Bascule (décidé le 2026-12-22, contrats `tests/accueil-contexte.spec.js`, `test_goals_api.py::TestContexte`) :
c'est le **sélecteur de contexte de la barre nav** (All = tout). L'accueil passe `?context=` à `/api/tasks` et
à `/api/goals`, et se recharge à chaque changement de contexte (pas sur les filtres projet/tags, `clientOnly`).
Le filtre de contexte est une expression Taskwarrior : `GET /api/goals?context=` le confie à un second export
(`task "(<filtre>)" +goal status:pending export`) au lieu de le réinterpréter ; statut et prochaine tâche
restent calculés sur tout le sous-arbre. Un objectif sans tag de contexte n'apparaît donc que sous All : les tags
se saisissent dans la fiche (`goals.html`, champ « Tags », liste qui remplace les tags de la tâche, `+goal` gardé).

Ajout rapide (décidé le 2026-12-22, contrat `tests/accueil-ajout.spec.js`) : un champ texte en tête de page ;
Entrée crée la tâche avec la description seule (`POST /api/task/add`), sans popup, et l'accueil se recharge.
Le rattachement à un projet passe par le « + » de la barre nav (popup complète), dont l'ajout recharge aussi
l'accueil. Aucun tag de contexte n'est ajouté : la tâche reste « à trier ».

Prochaine tâche d'un objectif : la tâche planifiée (`scheduled`) sur le moment, posée en revue hebdo. À défaut,
la plus urgente au sens de Taskwarrior dans le projet de l'objectif. Pas le solveur.
Précisé le 2026-12-21 (contrat `test_objectifs_prochaine.py`) : candidates = tâches en attente du sous-arbre,
hors `+goal`, hors sommeil (`wait` futur), hors bloquées ; « sur le moment » = `scheduled` ≤ maintenant (une
date sans heure tombe à minuit, donc compte dès le matin) ; entre plusieurs, la plus anciennement planifiée
(ce qui a glissé passe d'abord), à égalité la plus urgente. `GET /api/goals` renvoie `statut` et `prochaine`
pour chaque objectif.

Tâches prévues aujourd'hui (décidé le 2026-12-21, contrat `tests/accueil-aujourdhui.spec.js`) : tâches en
attente hors `+goal` et hors sommeil, journée prise dans le fuseau local du navigateur. Y figurent celles dont
le `scheduled` tombe aujourd'hui, et celles dont le `due` est aujourd'hui ou dépassé (avec la mention
« échéance aujourd'hui / dépassée »). Celles dont le `scheduled` est passé (**glissées**) sont seulement
comptées, « N tâches à replanifier », même si elles sont dues aujourd'hui : une tâche en retard doit être
replanifiée (cf. revue hebdo). La revue hebdo y apparaît comme n'importe quelle tâche. Tri par `scheduled`, puis échéances seules ;
total « N tâches, durée, M sans durée ».

À trier (décidé le 2026-12-21/22, contrat `tests/accueil-aujourdhui.spec.js`) : tâche en attente **sans
`estTime`**, planifiée ou non. Compté à part : **estimée mais non planifiée** (`estTime` posé, pas de
`scheduled`), car une tâche non planifiée ne sera jamais faite. Toutes les tâches en attente (la bascule
s'appliquera plus tard à toute la page), hors `+goal`, sommeil et `+shopping` (liste de courses) ; les
bloquées et la revue hebdo comptent. « À trier » est un simple nombre tant que l'écran de tri n'existe pas ;
« non planifiées » mène au calendrier.

Ajout rapide : sans aucun champ obligatoire. On peut rattacher la tâche à un objectif dès la création via la
popup d'édition existante, sans y être obligé.

Bandeau « Revue hebdo à faire » (décidé le 2026-12-22, contrat `tests/accueil-revue.spec.js`) : la revue est reconnue au tag `+review`. Le bandeau s'affiche tant qu'une tâche `+review` en attente, hors sommeil, a son échéance passée (`due` ≤ maintenant) ; plusieurs : « (N en attente) ». Il **ignore le contexte** de la barre (la revue est transverse). C'est un lien vers `revue.html`, que l'en-tête de l'accueil propose aussi en permanence.

### Revue hebdomadaire (10 minutes)

1. **Fait** cette semaine : la liste, pour le plaisir (1 min).
2. **Chaque objectif** : son statut, plus une phrase sur ce qui s'est passé (3 min).
3. **Ce qui a glissé** : pour chaque élément, *replanifier*, *découper* ou *lâcher*, rien d'autre (4 min).
4. **Prévu contre réel** de la semaine, calculé automatiquement (30 s).
5. **Les 3 priorités** de la semaine qui vient (1 min), qui deviennent les prochaines tâches de l'accueil.

Elle permet aussi d'ajuster les créneaux de la semaine (blocs, vacances) : elle pose directement les dates
`scheduled` des tâches, et le plan précédent est simplement remplacé. Rien d'autre n'est stocké, sauf une
**photo du plan** (tâches et estimations) prise au moment de la revue, sans laquelle l'étape 4 comparerait
le réel à un plan déjà retouché.

**Condition pour clore la revue** : aucun brouillon dans la liste à trier, aucune tâche en retard. Une tâche en
retard doit être replanifiée, sinon elle ne sera jamais refaite.

La revue est une tâche récurrente classique (`recur:weekly`, due le lundi, sans `until`). La clore = revue faite,
et **solde les revues précédentes restées en attente** : une seule revue à faire à la fois, et le bandeau de
l'accueil peut afficher le nombre de revues sautées.

Première version (2026-12-22, contrats `test_revue.py` et `tests/revue.spec.js`) : `revue.html`, sans nouveau
stockage. Elle montre le fait des 7 derniers jours, l'état des objectifs (même carte que l'accueil), les tâches en
retard, à trier, et la semaine à venir ; on replanifie dans le calendrier. Elle ignore le contexte de la barre.

- « En retard » : `scheduled` avant aujourd'hui, ou `due` avant aujourd'hui sans `scheduled` à venir. Replanifier
  suffit à en sortir. « À trier » : même définition que l'accueil, mais sans la revue elle-même.
- La condition de clôture est vérifiée par le serveur (`POST /api/revue/clore`), qui solde toutes les `+review` échues.
- Aucune revue dans la base : la page propose de la programmer (`recur:weekly due:monday`).
- **Pas encore fait**, faute de stockage décidé : la phrase par objectif, le prévu contre réel (photo du plan) et le
  marquage des 3 priorités.

### Tri quotidien

- L'écran des tâches sans date ni estimation, notées en vitesse, à préciser.
- En fin de journée : **« combien de temps pour ça, ça, ça ? »** sur les tâches terminées. Cette réponse
  alimente la mesure du réel, sans `start`/`stop`.

## Découpage

| Lot | Contenu | Dépend de |
|---|---|---|
| 1. Objectifs | tag `+goal` documenté, stockage, formulaire de revue trimestrielle, accès MCP | — |
| 2. Accueil | lignes d'objectifs, statut fréquence/temps, prochaine tâche, ajout rapide, tâches du jour, compteur à trier, bascule de contexte | 1 |
| 3. Renouvellement | naissance de la suivante N jours après la clôture | 1 |
| 4. Revue hebdo | les cinq étapes, ajustement des créneaux de la semaine | 1, 2 |
| 5. Tri quotidien | écran à trier, question de fin de journée | — |

Les lots 1 et 2 répondent seuls au symptôme d'origine.

Hors de ce chantier, menés à part :

- jeux d'essais visuels du solveur sur une base de test, du cas trivial à la semaine MOLE, avant de brancher
  le statut des livrables ;
- créneaux exclusifs et blocs dans le solveur (aujourd'hui une capacité par contexte, `planif/calendrier.py`) ;
- ouverture forcée de la revue hebdo le lundi à 10 h, ou au premier créneau libre. Pas de tâche planifiée
  Windows : un processus résident lancé depuis `startupFolder\links\`. Plus un rappel dans Claude et nvim-regie.

## Décisions techniques

- **Fiche d'un objectif.** Champs natifs d'abord : `description` (phrase), `project` (racine), `due` (fin),
  `scheduled` (début), `+goal`. Le reste dans **une seule annotation ASCII**, réécrite en entier à chaque
  modification, par exemple `goal: nature=frequency target=10 tolerance=20% slots=sat-13:00-17:00`.
  Pas d'UDA : aucun `taskrc` à modifier sur les pairs, et les créneaux ne tiennent pas dans un attribut scalaire.
  Écriture par `task import` : `task.exe` corrompt les accents passés en argument (AGENTS.md §5).
- **Renouvellement par hook `on-modify`**, qui fonctionne quelle que soit la façon de clore (interface, CLI,
  MCP, téléphone). Le délai est porté par la **tâche renouvelée** (`renew=30d` dans la même syntaxe
  d'annotation), pas par l'objectif : le hook n'a pas à interroger la base. Le hook est versionné dans le dépôt
  et installé explicitement sur chaque pair, pas propagé par Syncthing. Premier point à mesurer : le fork wilt00
  exécute-t-il les hooks sous Windows ?
- **Récurrence et `until`** (mesuré le 2026-12-18 sur le fork 3.5.0.6) : sur une tâche récurrente, `until` est la
  fin de la série, recopiée telle quelle sur chaque occurrence. Il ne peut donc pas servir à faire expirer une
  occurrence après un jour.
- **Un seul pair génère les occurrences récurrentes : ce PC.** Les autres pairs ont `recurrence=off` dans leur
  `taskrc`, sinon chaque machine générerait ses propres occurrences et la synchro les dupliquerait. Vaut pour
  toutes les tâches récurrentes, pas seulement la revue.
