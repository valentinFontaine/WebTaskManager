# Migration de la prod vers la synchro taskchampion

Procédure de l'étape 5 du chantier `synchro-taskchampion`, **à lancer par l'utilisateur lui-même**.
Elle fait passer la prod d'un fichier SQLite partagé par Syncthing à la synchronisation native de
Taskwarrior 3 (`task sync`), avec le serveur `taskchampion-sync-server` du téléphone (port **10222**,
lancé au démarrage par Termux:Boot, voir `serveur-synchro.sh`).

État au 2026-12-22, relevé en lecture seule :

- la base du PC (`C:/Users/irpaui/taskwarrior-prod`) n'est partagée par **aucun** dossier du
  Syncthing du PC : depuis le 2026-09-29, c'est de fait la seule base à jour ;
- le serveur du téléphone tourne et ne contient aucun client de prod ;
- le serveur de prod du PC (`../WebTaskManager-prod`, branche `prod`) est resté à `a149e9d` : il n'a
  ni le bouton « Sync » ni `wtm synchro`.

## Règles qui ne se discutent pas

1. **Un seul pair remplit le serveur : le PC.** Le téléphone et l'Arch partent d'une **base vide** et
   reçoivent tout par `task sync`. Synchroniser une base qui contient déjà les mêmes tâches créerait
   des opérations en double.
2. **Syncthing ne doit plus partager aucune base de travail** au moment où le téléphone ou l'Arch
   repartent d'une base vide : sinon Syncthing recopierait cette base vide (ou l'ancienne) par-dessus
   une autre.
3. **`recurrence=off` sur le téléphone et sur l'Arch.** Seul le PC génère les occurrences des tâches
   récurrentes ; deux générateurs produiraient des doublons, que la synchro transporterait partout.
4. Le **secret de chiffrement** et le **client_id** sont les mêmes sur les trois pairs. Sans le
   secret, ni le serveur ni ses instantanés ne servent à rien : en garder une copie dans un
   gestionnaire de mots de passe.

## 0. Préalables

- `master` poussé sur GitHub (le téléphone met à jour son clone par HTTPS anonyme).
- Serveur de prod du PC à jour : dans `../WebTaskManager-prod`, `git merge master`, puis redémarrage
  par `Webtaskmanager-prod.ps1`.
- Téléphone branché (`adb devices` → un appareil `device`), serveur en marche :
  `serveur-synchro.sh status` sur le téléphone, ou depuis le PC
  `adb forward tcp:10222 tcp:10222` puis `curl http://localhost:10222` (une réponse HTTP 400 suffit).
- Version de Taskwarrior de l'Arch relevée (`task --version`) : 3.x avec la synchro.

## 1. Dernière fusion

Si le téléphone ou l'Arch ont servi depuis le 2026-09-29, leurs modifications ne sont pas sur le PC.
Les repérer avant tout :

```powershell
# PC : export de la prod (lecture seule, seule commande permise sur la prod)
$env:TASKRC='C:/Users/irpaui/taskwarrior-prod/taskrc'; task export > prod.json
# téléphone (Termux) : task export > ~/export-tel.json, puis adb pull ; même chose sur l'Arch
python tools/wtm.py comparer prod.json export-tel.json
```

`comparer` liste les tâches présentes d'un seul côté et celles qui diffèrent, avec leurs champs et le
côté le plus récent. Reporter à la main sur le PC ce qui doit l'être (ou par un lot du serveur MCP).
**Ne pas faire `task import` de l'export entier** : l'import écrase les champs sans regarder `modified`.

## 2. Geler

- Ne plus rien saisir sur le téléphone ni sur l'Arch jusqu'à la fin.
- Dans Syncthing (téléphone, Arch, PC) : retirer tout dossier qui contient une base Taskwarrior
  (`~/.task`, `taskwarrior-prod/data`…). Garder `Tel-vers-pc` (instantanés du serveur, Send Only
  sur le téléphone, Receive Only sur le PC).
- Sauvegarde du PC : `python tools/wtm.py copie --source C:/Users/irpaui/taskwarrior-prod/taskrc --dest <dossier>`,
  plus une copie zip de `taskwarrior-prod/data`.

## 3. Identifiants de synchro

```powershell
python -c "import uuid, secrets; print('sync.server.client_id=' + str(uuid.uuid4())); print('sync.encryption_secret=' + secrets.token_urlsafe(32))"
```

Les noter dans le gestionnaire de mots de passe. Les trois lignes à ajouter au `taskrc` de chaque pair :

```
sync.server.url=http://localhost:10222
sync.server.client_id=<uuid>
sync.encryption_secret=<secret>
```

## 4. PC : remplir le serveur

1. Ajouter les trois lignes à `C:/Users/irpaui/taskwarrior-prod/taskrc`.
2. Téléphone branché :
   `python tools/wtm.py synchro --taskrc C:/Users/irpaui/taskwarrior-prod/taskrc --cible-prod`
   (`wtm` pose le `adb forward` lui-même).
3. Contrôle : sur le téléphone, `serveur-synchro.sh instantane` puis vérifier que
   `serveur-dernier.sqlite3` a grossi ; une seconde `wtm synchro` doit répondre sans rien envoyer.

À partir d'ici, le bouton « Sync » de l'interface du PC apparaît (il est masqué tant qu'aucun serveur
n'est configuré).

## 5. Téléphone : repartir d'une base vide

La base de prod du téléphone n'est **pas** `~/.task` : `~/.taskrc` pose
`data.location=/storage/emulated/0/Documents/Syncthing-Oneplus/taskWarrior/.task`, un dossier
Syncthing (relevé le 2026-12-22 ; elle était vide le 2026-12-23). `~/.task` n'est pas libre non plus :
il garde une base et un hook timewarrior de mars 2025. On ne déplace rien : le `taskrc` pointe vers une base neuve hors
de Syncthing, et l'ancienne reste en place comme sauvegarde (son partage a été retiré au §2).

Sous Termux :

```bash
cp ~/.taskrc ~/.taskrc.avant-migration-$(date +%Y%m%d)
mkdir ~/.task-synchro      # doit ne pas exister : sinon s'arrêter
# dans ~/.taskrc : commenter la ligne data.location et ajouter
#   data.location=/data/data/com.termux/files/home/.task-synchro
# et ajouter les trois lignes du §3, plus :
#   recurrence=off
task sync
task rc.context=none status:pending count   # même nombre que sur le PC
task export > ~/export-tel.json
```

`rc.context=none` : sans lui, un contexte actif filtre le compte (« No matches » trompeur pendant la
répétition du 2026-12-22). Le binaire amont ne connaît pas `_get rc.data.location` : vérifier la base
effective avec `task show data.location`.

Sur le PC : `adb pull` de `export-tel.json`, nouvel export de la prod, puis
`python tools/wtm.py comparer prod.json export-tel.json` : **code de retour 0 attendu** (aucun écart).

Puis l'interface du téléphone : `./deploy.sh` (met à jour le clone de prod et relance :1875 ; le
garde-fou Syncthing est sauté dès que `~/.taskrc` nomme un serveur). **Au 2026-12-22, `deploy.sh`
s'arrête à son étape 4** : 25 tests échouent sur le staging, aucun lié à la synchro (planificateur
absent du téléphone, module `mcp` absent du venv, deux tests qui supposent Windows ou le fork). Tant
qu'ils ne sont pas corrigés, mettre le clone de prod à jour à la main
(`git -C ~/phone-sync-projects/WebTaskManager pull --ff-only`, puis
`./venv/bin/pip install -r requirements.txt`) et relancer :1875. Pour la relancer au démarrage,
ajouter un second hook Termux:Boot, `~/.termux/boot/20-webtaskmanager` :

```sh
#!/data/data/com.termux/files/usr/bin/sh
cd "$HOME/phone-sync-projects/WebTaskManager" || exit 1
nohup ./venv/bin/python -m uvicorn main_fastapi:app --host 0.0.0.0 --port 1875 \
    >> "$HOME/webtaskmanager-prod.log" 2>&1 &
```

**Essai de la PWA** (reste de l'étape 4) : ouvrir `http://localhost:1875` dans Chrome sur le téléphone,
menu → « Installer l'application ». L'icône doit apparaître sur l'écran d'accueil et ouvrir
l'interface en plein écran. `localhost` suffit à Chrome : pas besoin de HTTPS.

## 6. Arch : même chose

Même procédure que le téléphone : base mise de côté, base vide, trois lignes + `recurrence=off`,
`adb forward tcp:10222 tcp:10222` (téléphone branché sur l'Arch), `task sync`, puis `comparer` avec
un export de la prod.

## 7. Usage courant

- **Synchroniser avant de calculer un plan.** Valider refuse déjà un plan si la base a changé depuis
  le calcul : une synchro entre les deux bloque sans dégât.
- Synchroniser en fin de session sur chaque pair (bouton « Sync », ou `wtm synchro`).
- Si une synchro répond « lancer `wtm reprise` » (serveur restauré en retard) : `wtm reprise` sur ce
  pair. Après toute restauration du serveur, la faire sur **chaque** pair ayant synchronisé depuis
  l'instantané restauré.

## Retour arrière

- Avant le §5 : retirer les trois lignes du `taskrc` du PC. La base du PC n'a pas changé de contenu.
- Après : sur le téléphone, remettre `~/.taskrc.avant-migration-*` en place (l'ancienne base n'a pas
  bougé) ; sur l'Arch, remettre la base mise de côté et retirer les lignes de synchro. Le PC garde
  tout.
