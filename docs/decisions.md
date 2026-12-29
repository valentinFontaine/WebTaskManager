<!-- Extrait verbatim de AGENTS.md §9 (déplacé le 2026-09-30). -->

## 9. Historique des décisions

### 2026-09-18 — Taskwarrior natif sur le PC de travail

Le problème : l'app ne tournait que sur le téléphone, donc impossible de coder et tester sur le
PC (pas de droits admin, pas de WSL). Deux options avaient été envisagées — réécrire un backend
Windows imitant Taskwarrior, ou pousser le code vers le téléphone à chaque itération.

Résolu par l'installation de **Taskwarrior 3.5.0 natif sur Windows** :
fork [wilt00/taskwarrior](https://github.com/wilt00/taskwarrior), via Scoop, sans droits admin.

```powershell
scoop bucket add wilt00 https://github.com/wilt00/scoop-bucket
scoop install wilt00/taskwarrior
```

Validé sur base isolée : UDA, urgency avec coefficients personnalisés, `export`, `_projects`,
`+LATEST`, `add` via `shell=True` avec apostrophes/parenthèses, et le filtre composé de
`twplanner.py`. La réécriture d'un backend Windows est donc **abandonnée** : son vrai coût
n'était pas les ~10 commandes appelées, mais le DSL de filtre, le calcul d'urgency, les
dépendances, la récurrence et les contextes — avec un risque de divergence silencieuse sur des
données réelles synchronisées.

**Correction du 2026-09-18** : cette validation ne comportait en réalité **aucun caractère
accentué**, et la mention « avec accents » ci-dessus était fausse. Deux défauts distincts et
cumulés ont été trouvés depuis, puis corrigés — voir
`openspec/changes/fix-nonascii-argv-windows/` et §5.

### 2026-09-18 — Passage au modèle deux clones + git

Le transfert de fichiers (`pull.ps1`) est abandonné au profit de deux clones git (PC et
téléphone) avec un remote commun. Sûr ici parce que git ne transporte que du code : les données
restent sur le canal Syncthing.

Correctif associé : `playwright.config.js` pointait sur `python3 app.py` / port 5000 (l'ancien
backend Flask) et `tests/task-manager.spec.js` codait `http://localhost:5000` en dur,
court-circuitant `baseURL`. Les deux ont été corrigés, la cible est paramétrable par
environnement, et le garde-fou `TASKRC` a été ajouté.

### 2026-12-18 — Synchro par taskchampion, serveur sur le téléphone

Le problème : Syncthing synchronise des **fichiers**. Deux pairs qui modifient
`taskchampion.sqlite3` entre deux passages produisent un `sync-conflict`, et le camp perdant perd
ses modifications ; c'est ce qui a obligé à fusionner des instances à la main.

Retenu : la synchronisation native de Taskwarrior 3 (`task sync`), avec `taskchampion-sync-server`
compilé sous Termux (`cargo install`) et **hébergé sur le téléphone**. Chaque pair garde sa base
complète et travaille hors ligne ; les PC synchronisent quand le téléphone est branché
(`adb forward`). Chiffrement de bout en bout. Syncthing ne sert plus qu'à sauvegarder les
instantanés du serveur vers les PC.

Écarté :
- un fichier de serveur par appareil : les bases ne se rejoindraient jamais, et faire lire à un
  pair la boîte d'un autre casse la chaîne de versions ;
- un serveur toujours allumé ou hébergé en ligne : pas de machine allumée en permanence, perte de
  l'usage hors ligne, données pro chez un tiers ;
- une app Android native : tout le calendrier à recoder ; à reconsidérer si la PWA ne suffit pas ;
- un agenda CalDAV modifiable dans les deux sens (déjà écarté le 2026-09-23).

Mesuré avant de décider (2026-12-18) : le serveur compile sous Termux en 4 min ; l'amont `3.5.0`
et le fork du PC se synchronisent dans les deux sens ; conflit sur un même champ → le plus récent
gagne ; Termux survit à la veille profonde forcée. Outillage : `serveur-synchro.sh`,
`wtm synchro|reprise|comparer`, `POST /api/sync`, PWA. Bascule : `docs/migration-synchro-taskchampion.md`.

### Fait

- créer le remote git et cloner proprement sur le PC
- aligner les versions de Taskwarrior entre PC et téléphone (les deux sont en 3.5.0 ; seule
  la différence fork/amont subsiste)
- étendre `.gitignore` pour un `taskrc` local
- `seed-staging.sh` et `deploy.sh` (cf. §7)

### Reste à faire

- faire tourner `seed-staging.sh` sur le téléphone : le clone de staging n'existe pas encore

### 2026-12-29 — Serveur réactif : routes en parallèle, urgence héritée recalculée

Le problème : chaque `task export` prend plusieurs secondes sur la base réelle, et les routes `async def`
bloquaient tout le serveur pendant ce temps. L'héritage d'urgence (`urgency.inherit=on`) en coûte à lui
seul les quatre cinquièmes.

Retenu : routes en `def` (un fil chacune), écritures une à une (`@ecriture`), export sans héritage puis
recalcul en Python (`urgences.py`). Règle mesurée sur le fork `3.5.0.6` : une tâche vaut
`max(son urgence, celles des tâches ouvertes qu'elle bloque) + 0,01`. Sur une copie de la base réelle,
mêmes valeurs et même ordre que Taskwarrior. Vérifié aussi sur l'amont `3.5.0` du téléphone
(504 tâches, même ordre).

Mesuré sur la copie : `/api/tasks` 3,2 s → 0,8 s ; une autre requête pendant ce temps 2,9 s → 3 ms.

Écarté : couper l'héritage sans le recalculer (l'ordre des tâches changerait).

Le même jour, `python main_fastapi.py` coupe QuickEdit dans sa console (`console.py`) : un clic dans la
fenêtre y suspend l'affichage, et avec lui le serveur. C'est la cause probable, non prouvée, d'un gel.
