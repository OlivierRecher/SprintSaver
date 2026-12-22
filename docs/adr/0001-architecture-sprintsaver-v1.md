# ADR 0001 — Architecture de SprintSaver v1

- **Statut** : accepté
- **Date** : 2026-11-23

## Contexte

On veut un outil qui surveille des projets GitLab, prend en charge les tickets marqués d'un label, et les mène jusqu'à une merge request prête à relire : tests qui prouvent les critères du ticket, code, boucles de tests et de review autonomes, CI verte. L'utilisateur relit ensuite la MR comme celle d'un collègue.

Le travail d'ingénierie (comprendre, tester, coder, relire) est confié à Claude. Les skills qui guident ce travail doivent pouvoir être améliorés au fil des tickets, sans toucher à l'orchestration.

Environnement de départ : gitlab.com (tier Premium), un Mac de développeur avec Claude Code connecté à un compte Claude entreprise, des projets cibles de stacks variées.

## Décisions

### 1. Un orchestrateur déterministe qui pilote des sessions Claude

SprintSaver est un **CLI Node.js écrit en TypeScript**. Le code de l'orchestrateur gère tout ce qui doit être fiable : interrogation de GitLab, machine à états, compteurs d'itérations, plafonds, attente de la CI, écritures sur GitLab, git push.

Claude n'intervient que dans les phases d'ingénierie, via le **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`). Chaque phase est une session distincte, avec ses propres skills, son modèle et sa sortie structurée.

**Pourquoi** : une boucle « jusqu'à zéro finding » ou « jusqu'à CI verte » pilotée par un prompt peut s'oublier, se contourner ou tourner sans fin. Dans le code, elle se teste. Cette séparation permet aussi de faire évoluer les skills sans toucher à l'orchestration.

### 2. Authentification Claude par le login Claude Code existant

Pas de clé API. Le SDK s'appuie sur le CLI `claude` installé et sur sa session (compte entreprise). `ANTHROPIC_API_KEY` ne doit pas être défini dans l'environnement de l'outil.

Conséquence : on ne plafonne pas un budget en dollars. Les plafonds portent sur les itérations et la durée (§ 8). Le coût estimé que renvoie le SDK est seulement journalisé.

### 3. Exécution locale, par polling, un ticket à la fois

- L'outil tourne sur le poste de l'utilisateur, lancé à la main (`sprintsaver watch`). Pas de webhook ni de service système en v1.
- Il interroge GitLab toutes les ~2 minutes.
- Il traite **un seul ticket à la fois**. Les autres attendent dans une file **FIFO**, triée par date d'ajout du label (tous projets confondus).

### 4. GitLab : déclencheur, statut, identité

- **Déclencheur** : le label `auto::ready`. C'est le seul label créé par l'outil, au moment de `init`.
- **Verrou** : l'outil retire `auto::ready` dès la prise en charge. Pour relancer un ticket bloqué, l'utilisateur remet le label.
- **Statut** : on utilise le champ Status natif des work items (GraphQL). `init` détecte les statuts disponibles et fait mapper trois rôles : *en cours*, *livré en review*, *bloqué*. Chaque rôle a sa propre cible, statut natif **ou** label : une instance qui n'a qu'un statut natif « In progress » mappe *en cours* dessus et les deux autres rôles sur des labels, que `init` propose de créer.
- **Identité** : on utilise par défaut le Personal Access Token de l'utilisateur (scope `api`). La branche, les commits et la MR sont à son nom. La MR lui est **assignée** (assignee). Pas de reviewer. Un Project Access Token est accepté en alternative (voir l'amendement 1). Le jeton n'est jamais stocké par SprintSaver : la connexion est celle de glab (voir l'amendement 2).
- **Écritures** : seul l'orchestrateur écrit sur GitLab et pousse sur le remote. Les sessions Claude ont un accès GitLab en **lecture seule**, via des outils MCP exposés par l'orchestrateur : recherche de tickets, lecture de tickets, de MR et de diffs.
- **Ticket gelé** : on considère que personne ne modifie le ticket pendant son traitement. L'outil ne le relit pas entre les phases.
- **Commentaires** : trois au maximum par passage sur le ticket :
  - **prise en charge** : plan, type retenu, classement des cases en testable ou non testable ;
  - **blocage ou besoin d'info** : cause et questions ;
  - **livraison** : lien vers la MR et résumé.

### 5. Critères d'acceptation = les cases à cocher du ticket

- Les critères sont **toutes les cases à cocher markdown** de la description (`- [ ]`, `* [ ]`), où qu'elles se trouvent. Le texte autour peut être libre et les cases dans les blocs de code sont ignorées.
- La phase d'analyse classe chaque case comme **testable** ou **non testable**.
- Une case n'est cochée que si un test la prouve et que la vérification indépendante (§ 7) l'a confirmé. C'est l'orchestrateur qui coche les cases à la livraison.
- Les cases non testables restent décochées. Elles sont listées dans la MR avec une raison d'une ligne et **ne bloquent pas** la livraison.
- *(Amendement 10 : les cases des commentaires comptent aussi, et l'absence de case ne bloque plus.)*
- S'il n'y a aucune case, ou en cas d'ambiguïté bloquante, l'outil passe le ticket en *bloqué*, pose ses questions en commentaire et mentionne l'auteur. Les ambiguïtés mineures sont tranchées par des hypothèses documentées dans la MR.

### 6. Worktrees isolés et préparés

- Un **clone de référence** par projet : `~/.sprintsaver/repos/<projet>`.
- Un **worktree par ticket** : `~/.sprintsaver/worktrees/<projet>-<iid>`, sur la branche `sprintsaver/<iid>-<slug>`, créée depuis la branche par défaut fraîchement fetchée.
- **Préparation**, avant toute session agent :
  - copie des fichiers ignorés par git listés dans le `.worktreeinclude` du dépôt (convention Claude Code), sinon dans la liste de la config ;
  - exécution de la commande de setup du projet ;
  - clonage copy-on-write (APFS, `cp -c`) des dossiers de dépendances lourds déclarés dans la config.
- **Nettoyage** : le worktree est supprimé une fois la MR passée en Ready. Il est **conservé** si le ticket est bloqué, pour inspection. La branche reste toujours sur le remote.
- **Reprise** : quand `auto::ready` est remis, l'outil reprend sur la branche existante. Il refait l'analyse en tenant compte des nouveaux commentaires et remet les compteurs à zéro. Pour repartir de zéro, il suffit de supprimer la branche et le fichier d'état.

### 7. Déroulé d'un ticket

1. **Prise en charge** : retrait du label, statut *en cours*, worktree préparé.
2. **Analyse** : lecture de la description, de tous les commentaires, des images jointes et des tickets liés (un seul niveau). Le type vient du type GitLab et des labels, via un mapping de config, avec une classification par Claude en repli. Recherche de précédents (§ 9). Classement des cases. Commentaire de prise en charge.
3. **Écriture des tests, red-first** : les tests sont écrits avant le code et doivent échouer. Pour un bug, on commence par un test qui reproduit le défaut.
4. **Implémentation**, puis **boucle test/fix** jusqu'à ce que toute la suite passe en local.
5. **Boucle de review** :
   - une session **neuve**, sans le contexte du codeur, relit le diff ;
   - une session de **vérification des critères** contrôle que chaque test associé à une case asserte réellement ce critère.
   - La boucle s'arrête quand il n'y a plus de finding **bloquant** : bug, critère non couvert, faille de sécurité, régression. Les nits restants vont dans la MR.
6. **Push et MR Draft**, puis **boucle CI** :
   - un job en échec est d'abord relancé une fois, pour écarter un test instable ;
   - s'il échoue encore, l'outil regarde le dernier pipeline de la branche par défaut. Si elle est rouge, il **coupe immédiatement** : statut *bloqué*, commentaire « CI de `<branche>` cassée, indépendante du ticket » ;
   - sinon, les logs des jobs en échec partent à la session `ci-fix`. Tout changement de code fait par la CI déclenche une passe de review sur le delta.
   - Il n'y a pas de vérification de la CI de la branche par défaut avant la prise en charge.
   - Un pipeline **en attente faute de runner** (statut `pending`, tous ses jobs en attente marqués `stuck` par GitLab : aucun runner en ligne ne peut les prendre) n'est pas attendu jusqu'au plafond de temps : la phase CI est sautée, le commit est accepté comme pour un projet sans CI, et la MR porte une section « CI non exécutée » avec le lien du pipeline. Une CI verte sur un commit suivant retire la mention. Le pipeline n'est pas annulé : il partira si un runner revient.
7. **Finalisation** :
   - rebase sur la branche par défaut ; en cas de conflit, résolution par l'agent puis nouvelle passe de tests, de review sur le delta et de CI ;
   - MR passée en **Ready** et assignée à l'utilisateur ;
   - cases prouvées cochées sur le ticket, statut *livré en review*, commentaire de livraison, suppression du worktree.

**Commits** : un commit par étape logique au format conventional commits (`test:`, `feat:`/`fix:`, `fix(review):`, `fix(ci):`), à l'identité git de l'utilisateur, **sans trailer de co-auteur**.

**Description de la MR** (format remplacé par l'amendement 7) :

```
## Ticket #<iid>
## Captures avant / après, changements de données et d'API (amendement 3)
## Critères
- [x] <critère> → `<test>` : ce qu'il vérifie
- [ ] <critère> (non testable : <raison>)
## Tests ajoutés / modifiés
- `<test>` (ajouté|modifié) : une ligne d'explication
## Hypothèses, nits restants, jobs instables
```

### 8. Plafonds et échec

Valeurs par défaut, modifiables dans la config :

| Plafond | Défaut |
|---|---|
| Itérations test/fix | 5 |
| Itérations de review | 3 |
| Itérations CI | 3 |
| Durée totale par ticket | 3 h |

Quand un plafond est atteint, l'outil pousse la branche WIP, passe le ticket en *bloqué*, commente avec un résumé de ce qui bloque et passe au ticket suivant.

Un fichier d'état JSON par ticket (`~/.sprintsaver/state/<projet>-<iid>.json`) enregistre la phase atteinte, les compteurs, la branche et l'id de la MR. Il permet de reprendre après un crash ou un Ctrl+C. On n'utilise pas de base de données : un seul ticket à la fois ne le justifie pas, et un fichier JSON se lit et se corrige à la main.

### 9. Skills

- Format **SKILL.md standard de Claude Code**, versionnés dans le dépôt SprintSaver :

  ```
  skills/
    phases/    analyse, write-tests, implement, test-fix, review,
               verify-criteria, ci-fix, mr-writeup, ui-captures, retro
    types/     bug, feature
    projects/  <projet>.md
  ```

- **Sélection déterministe** : l'orchestrateur choisit les skills de chaque session (phase + type + projet) et les injecte dans le prompt système. Le SDK est lancé avec `settingSources: []` pour qu'aucun skill ou réglage personnel ne s'ajoute de façon implicite. Le `CLAUDE.md` du dépôt cible, s'il existe, est injecté explicitement.
- **Types en v1** : `bug` et `feature`. Tout le reste passe par le flux `feature`.
- **Précédents** (skill `bug` en priorité, disponible aussi pour `feature`) : recherche de tickets fermés du même projet par mots-clés (top ~5), puis des MR mergées qui les ont fermés et de leurs diffs, complétée par `git log -S/--grep` et `git blame` sur les zones suspectes. L'agent juge la pertinence de chaque précédent et réutilise ce qui s'applique. Pas d'index vectoriel en v1.
- **Modèles** : Opus pour l'analyse, les tests, l'implémentation, la review et la vérification des critères. Sonnet pour la rédaction de la MR, la rétro et le tri des précédents. Surchargeable par phase dans la config.

### 10. Amélioration continue des skills

- **Rétro** en fin de ticket, désactivable dans la config (`retro.enabled`). Elle lit uniquement les **résumés factuels de phase** produits par l'orchestrateur : itérations, tests en échec, findings, erreurs de CI, durées. Elle propose un patch sur les skills, surtout sur `projects/<projet>.md`, que l'utilisateur relit et applique lui-même.
- **Transcripts complets** de chaque session, dans `~/.sprintsaver/runs/<projet>-<iid>/`. Ils sont réservés au diagnostic humain, purgés après 30 jours et désactivables.
- **Règle** : aucune trace d'un ticket passé n'est jamais injectée dans une session qui traite un ticket. Les sessions ne voient que leurs skills et le ticket courant, ce qui évite que l'outil reproduise ses anciennes trajectoires.

### 11. Permissions des sessions agent

Mode `bypassPermissions`, avec le répertoire de travail fixé sur le worktree. Un hook `PreToolUse` refuse `git push`, toute commande git qui touche au remote et toute écriture hors du worktree. C'est le seul garde-fou en v1.

### 12. Configuration et CLI

- `~/.sprintsaver/config.yaml` (hors dépôt, contient le token) : token, username de l'utilisateur, projets suivis, et pour chaque projet la branche par défaut, les commandes de setup, de build et de test, les fichiers à copier, les dossiers à cloner, le mode de test (`local` ou `ci-only`), le mapping des statuts et le mapping type ↔ labels. S'y ajoutent les plafonds, les modèles par phase et les options de rétro et de transcripts.
- Commandes :
  - `sprintsaver init` : scan de GitLab et choix des projets. ~~Les commandes sont **proposées par une session Claude en lecture seule** (outils Read, Glob, Grep), puis validées une à une par l'utilisateur. Une détection simple prend le relais si l'analyse échoue. Viennent ensuite le mapping des statuts et la création des labels manquants, sur proposition.~~ Remplacé par l'amendement 5 : un agent de configuration propose la config complète de chaque projet, commandes vérifiées par une exécution réelle, et l'utilisateur la valide avant toute écriture. La config produite reste modifiable à la main ;
  - `sprintsaver watch` : boucle continue ;
  - `sprintsaver run <projet>#<iid>` : traite un ticket précis tout de suite, même sans label ; `--accept-ci` livre un ticket bloqué par la CI sans pipeline vert (amendement 7) ; `--isolated` ne produit que la MR, sans rien écrire sur le ticket (amendement 15) ;
  - `sprintsaver status` : ticket en cours, phase, file d'attente.
- Mode de test par projet : `local` par défaut. `ci-only` pour les projets qui ne peuvent pas tester en local : la boucle test/fix passe alors par des pushes et la CI.

## Conséquences

- **Positives**
  - Comportement reproductible et testable.
  - Quand une phase échoue, on sait quel skill corriger.
  - L'utilisateur reçoit des MR déjà vérifiées, avec la preuve critère ↔ test.
  - Aucun coût API à gérer.
- **Négatives**
  - L'outil ne tourne que quand le poste est allumé et `watch` lancé.
  - Un ticket à la fois limite le débit.
  - Le PAT personnel fait de l'utilisateur l'auteur des MR : l'approbation peut être bloquée si le projet interdit l'approbation par l'auteur.
  - `bypassPermissions` sans sandbox fait confiance au contenu des tickets.
- **À surveiller** : la convergence des boucles (les plafonds sont des estimations de départ) et la qualité de la recherche de précédents par mots-clés.

## Amendement 1 — Project Access Token en alternative (2026-11-23)

- **Statut** : accepté

### Contexte

Certaines organisations interdisent les Personal Access Tokens ou veulent limiter le périmètre du jeton à un projet. Or un Project Access Token crée un utilisateur bot : `GET /user` renvoie 404 avec ce jeton, donc `init` ne peut pas y lire l'identité de l'utilisateur.

### Décision

Deux types de jeton sont supportés, tous deux avec le scope `api` :

- **Personal Access Token** (défaut, inchangé) : un jeton valable pour tous les projets suivis, auxquels l'utilisateur a accès. L'identité est celle du propriétaire du jeton.
- **Project Access Token** : un jeton par projet, avec le rôle Developer au minimum. Les branches, les pushs et la MR sont faits par le bot du projet.

Conséquences sur le comportement :

- **Assignee** : la MR est assignée à l'**utilisateur humain**, jamais au bot. Avec un Project Access Token, `init` demande son username et en résout l'id par `GET /users?username=`. `gitlab.username` et `gitlab.userId` désignent donc toujours l'humain.
- **Détection du type** : `init` essaie `GET /user`. Un 404 ou un 403 sur cette route indique un jeton de projet. L'outil le dit explicitement et passe au parcours « jeton de projet » au lieu d'échouer. Un 401 reste une erreur de jeton invalide.
- **Config** : ~~le jeton global reste dans `gitlab.token`. Chaque projet peut porter un `token` qui prend le dessus sur le global.~~ Remplacé par l'amendement 2 : aucun jeton dans la config, la connexion est celle de glab.
- **Auteur** : avec un jeton de projet, l'auteur de la MR est le bot. L'identité git des commits reste celle de l'utilisateur, comme avant. Le rôle de l'orchestrateur ne change pas : lui seul écrit sur GitLab et pousse.
- **`doctor`** : il vérifie le jeton de chaque projet. Pour un jeton de projet, il ne compare pas l'utilisateur à la config : il vérifie que le projet est accessible et que le scope `api` est bien là.

### Pourquoi

Le PAT reste le défaut parce qu'il donne la meilleure expérience : MR à ton nom, un seul jeton, un seul `init`. Le jeton de projet répond à une contrainte d'organisation, au prix d'un jeton par projet et d'un auteur de MR qui n'est plus l'utilisateur.

### Conséquences

- **Positives** : un périmètre de jeton limité au projet, et aucun PAT à créer là où la politique de l'organisation l'interdit.
- **Négatives** :
  - un jeton à créer, à renouveler et à ranger par projet ;
  - le bot étant l'auteur de la MR, l'utilisateur peut approuver sa propre MR, ce qui contourne la règle « pas d'approbation par l'auteur » pour ses propres tickets ;
  - les commits portent l'identité git de l'utilisateur alors que la MR est ouverte par le bot.

## Amendement 2 — Connexion déléguée à glab (2026-11-23)

- **Statut** : accepté. Remplace la partie « Config » de l'amendement 1.

### Contexte

L'utilisateur ne veut aucun jeton d'accès en clair dans la config de SprintSaver. Il utilise déjà la CLI GitLab `glab`, qui sait créer, ranger et renouveler une connexion.

### Décision

- **glab seul** : la connexion GitLab est celle de `glab auth login` pour l'hôte de `gitlab.url`. SprintSaver ne stocke **aucun** jeton : ni dans `config.yaml`, ni dans un trousseau à lui. Où et comment glab range le jeton relève de glab (trousseau du système par défaut).
- **Lecture** : SprintSaver relit le jeton par `glab auth status --hostname <hôte> --show-token`, le garde en mémoire pour la durée du processus, et le relit une fois sur un 401. Cette relecture couvre un jeton OAuth (`glab auth login --web`) arrivé à expiration.
- **Usage** : l'API REST et GraphQL reçoit le jeton en `Authorization: Bearer`, ce qui marche pour un PAT, un Project Access Token et un jeton OAuth. Les opérations git (clone, fetch, push) reçoivent un en-tête `Authorization: Basic oauth2:<jeton>`, passé par variables d'environnement, comme avant.
- **`init`** : il vérifie que glab est installé et connecté, et propose de lancer `glab auth login` sinon. Il ne demande plus de jeton. La détection du jeton de projet (amendement 1 : 404, 403 ou compte `bot` sur `GET /user`) et la question du username restent.
- **Config** : `gitlab` ne contient plus que `url`, `username` et `userId`. Un ancien champ `token`, global ou par projet, est ignoré au chargement et disparaît à la sauvegarde suivante.
- **`doctor`** : il vérifie que glab est installé et connecté, avec quel compte (sans comparaison pour un bot), puis que chaque projet est accessible avec le scope `api`. Pour une connexion OAuth, le scope n'est pas lisible : c'est un avertissement, pas une erreur.

### Conséquences

- **Positives** :
  - aucun secret géré par SprintSaver ;
  - un seul `glab auth login`, réutilisé par l'outil de l'utilisateur ;
  - les connexions OAuth fonctionnent aussi.
- **Négatives** :
  - glab devient une dépendance, à installer et connecter sur chaque machine ;
  - glab ne garde qu'une connexion par hôte : avec un Project Access Token, on ne suit qu'**un projet par hôte** ;
  - le format de `glab auth status --show-token` n'est pas documenté par glab. Sa lecture est tolérante (stdout et stderr, « Token: » ou « Token found: »), et une sortie illisible donne une erreur explicite.

## Amendement 3 — Avant / après dans la description de MR (2026-11-23)

- **Statut** : accepté. Complète le format de description de MR du § 7.

### Contexte

Le relecteur voit le code et la preuve critère ↔ test, mais pas l'effet du changement. Pour un changement d'interface, il doit lancer l'application pour voir l'écran. Pour un changement de données ou d'API, il doit reconstituer le contrat à partir du diff.

### Décision

- **Classement** : la session `mr-writeup` classe le changement d'après le diff, dans sa sortie structurée : `ui`, `data`, `endpoint`, plusieurs ou aucune. Pour `ui`, elle désigne 1 à 4 écrans à capturer (libellé, route ou parcours). Pour `data` et `endpoint`, elle donne, pour chaque contrat touché, un même exemple avant et après, tiré du code et des tests.
- **Données et API** : l'orchestrateur rend chaque contrat dans une section « Changements de données et d'API », sous forme de bloc ```diff calculé par lui (diff ligne à ligne déterministe entre l'avant et l'après). Seules les lignes changées apparaissent en `-` / `+`.
- **Interface** : une nouvelle phase `ui-captures` (Sonnet par défaut, une session) capture chaque écran avant et après :
  - l'orchestrateur crée un worktree détaché sur le merge-base du ticket, `~/.sprintsaver/worktrees/<projet>-<iid>.avant`, et le prépare comme le worktree du ticket (§ 6) ;
  - la session lance l'application dans les deux worktrees et écrit des PNG dans `.sprintsaver/captures/` du worktree du ticket. Le garde-fou (§ 11) l'autorise à écrire aussi dans le worktree « avant » ;
  - l'orchestrateur ne retient que les images de ce dossier, les téléverse dans les uploads du projet (`POST /projects/:id/uploads`, écriture faite par lui seul, § 4) et les place dans un tableau « Avant | Après » par écran ;
  - le worktree « avant » est supprimé après la session, et toute modification laissée dans le worktree du ticket est annulée (le code a déjà été relu et validé par la CI).
- **Moment** : après la rédaction, juste avant de passer la MR en Ready, une fois le rebase et la CI terminés. Les captures montrent donc le code livré.
- **Jamais bloquant** : un échec (application impossible à lancer, authentification, session en erreur, téléversement refusé) ne bloque pas la livraison. La MR le dit en une ligne (« Captures non réalisées : … »), sans détail local (chemins, sorties de commande), qui reste au journal. Seul un arrêt demandé interrompt la phase, et le ticket reprend plus tard.
- **Config** : `screenshots.enabled` (défaut `true`) coupe la phase pour tous les projets. La façon de lancer une application et ses données de démo vont dans le skill du projet (section « Captures d'écran »).

Format de la description, en plus du § 7 :

````
## Résumé
## Captures avant / après
### <écran>
| Avant | Après |
|---|---|
| ![…](/uploads/…) | ![…](/uploads/…) |
## Changements de données et d'API
### `<contrat>` (API|données, ajouté|modifié|supprimé)
```diff
 {
-  "total": 12.3
+  "total": 12.30
 }
```
## Critères
…
````

### Conséquences

- **Positives** : le relecteur voit l'effet du ticket sans lancer l'application ni lire tout le diff ; le diff des contrats est calculé par l'orchestrateur, donc exact par rapport aux exemples.
- **Négatives** :
  - une session et une préparation de worktree de plus pour chaque ticket d'interface, et un temps de démarrage de l'application à payer deux fois ;
  - les exemples avant/après des contrats sont rédigés par le modèle à partir du code : ils illustrent le changement, ils ne sont pas extraits d'une exécution réelle ;
  - la capture dépend de la possibilité de lancer l'application en local et d'un navigateur headless sur le poste (Playwright du dépôt ou Chrome).

## Amendement 4 — Claude in Chrome pour la review et les captures (2026-11-24)

- **Statut** : accepté. Complète l'amendement 3 et le § 11.

### Contexte

La review ne voit le résultat qu'à travers le code et les tests : un rendu cassé, une erreur JavaScript ou un parcours sans issue lui échappent. Les captures de l'amendement 3 passent par un navigateur headless lancé en ligne de commande, qui se prête mal à un parcours (clic, saisie, connexion de démo) et à un cadrage sur la zone qui change. Le poste a Chrome et l'extension Claude in Chrome, que Claude Code sait piloter (`--chrome`).

### Décision

- **Phases** : `config.chrome.phases`, par défaut `review` et `ui-captures`. Leurs sessions sont lancées avec `--chrome` et reçoivent le skill d'outil `skills/tools/chrome/SKILL.md`. Toutes les autres sont lancées avec `--no-chrome`, pour qu'un réglage personnel de Claude Code ne l'active pas en douce. `chrome.enabled` (défaut `true`) coupe tout.
- **Review** : quand le diff change un écran, la session lance l'application et la parcourt selon les critères du ticket. Un défaut vu à l'écran n'est bloquant qu'avec ses étapes de reproduction ; un goût visuel reste un nit. La règle du § 5 ne change pas : une case n'est cochée que si un test la prouve.
- **Captures** : Claude in Chrome passe en tête des outils de capture. L'image est enregistrée par `save_to_disk` (JPEG pour une capture, PNG pour un zoom sur une région), puis copiée dans `.sprintsaver/captures/`. L'orchestrateur accepte déjà ces deux formats.
- **Garde-fou** (§ 11) : le navigateur est celui de l'utilisateur, avec ses sessions ouvertes. Le hook refuse toute navigation hors de l'hôte local (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`), y compris dans un `browser_batch`, ainsi que `file_upload`, `upload_image` et `gif_creator`.
- **Repli** : sans extension connectée ou si Chrome ne répond pas, la session ne s'y attarde pas et revient aux outils de l'amendement 3. `doctor` signale une extension absente par un avertissement.

### Conséquences

- **Positives** : la review voit l'effet du code ; les captures suivent un vrai parcours et se cadrent sur ce qui change.
- **Négatives** :
  - les sessions ouvrent des onglets dans le Chrome de l'utilisateur pendant `watch` (un groupe d'onglets à part, fermé en fin de session) ;
  - la review d'un ticket d'interface coûte un lancement d'application de plus ;
  - la restriction de navigation porte sur les appels d'outils : un lien cliqué ou du JavaScript exécuté dans la page peut encore changer d'origine. Comme le reste du garde-fou, elle vise les dérives du modèle, pas un adversaire.

## Amendement 5 — Agent de configuration et commandes vérifiées (2026-11-24)

- **Statut** : accepté. Remplace la session Claude en lecture seule de `init` (§ 12).

### Contexte

La session en lecture seule de `init` proposait setup, build et test d'après la doc du dépôt (README, Makefile), sans que personne ne les exécute avant le premier ticket. Une classe d'échecs passait inaperçue : la commande dépend du runtime par défaut de la machine (celui du PATH), alors que le projet exige une autre version, déclarée dans la CI, un Dockerfile, un fichier de version, une contrainte du manifeste ou seulement en prose. Le setup échouait au premier ticket, qui finissait bloqué sur GitLab. La config doit marcher sur la machine de l'utilisateur et le rester quand cet environnement évolue (mise à jour du runtime système).

### Décision

- **Agent de configuration** : pendant `init`, une session Agent SDK par projet produit une proposition complète (nom court, checkout local, stack, setup, build, test, mode de test, pipeline surveillé, fichiers à copier, dossiers de dépendances, mapping des statuts, labels de type), avec une explication, les versions de toolchain relevées et les prérequis manquants. Le reste reste déterministe : instance, connexion glab, identité, choix des projets, auteur des commits.
- **Données par outils MCP in-process**, limités au projet : infos du projet et config actuelle, labels, statuts natifs, config CI (fusionnée par `GET /projects/:id/ci/lint` quand le rôle le permet, sinon le fichier brut), recherche bornée d'un checkout local (dossiers usuels du dossier personnel, profondeur 4, 20 000 dossiers et 8 s au plus, remotes lus dans la config git), noms des fichiers ignorés de ce checkout. Aucun outil n'écrit sur GitLab.
- **Sous-agent `detect-commands`**, déclaré par l'option `agents` du SDK et appelé par l'agent principal, au premier plan (`background: false`) : l'agent principal attend son rapport avant de rendre sa sortie.
  - il relève les versions exigées dans toutes les sources (CI, Dockerfile, fichiers de version, manifestes, prose) ;
  - il les compare à la machine par des sondes de version en lecture seule : une liste fermée d'outils et de commandes fixes (`--version`, versions connues des gestionnaires de versions), lancées par l'orchestrateur, sans Bash ;
  - il propose des commandes qui **fixent explicitement la version** au lieu de dépendre du défaut du PATH, de préférence par un gestionnaire de versions déjà installé, sinon par une installation versionnée explicite. Si c'est impossible, il le déclare comme **prérequis**.
- **Rôle des commandes** : la commande de test est la seule que le moteur exécute pour valider une modification (§ 7). Elle porte donc toutes les vérifications bloquantes de la CI qui tournent en local (typecheck, lint, tests…). La commande de build n'est qu'une indication donnée aux agents.
- **Vérification réelle**, par l'orchestrateur : l'outil `verify_commands` crée un worktree jetable de la branche par défaut, le prépare comme pour un ticket (§ 6), lance setup → test → build → test relancé avec le timeout des commandes (le test juste après le setup, comme dans un ticket où le moteur ne lance jamais le build ; des tests rouges n'empêchent pas de vérifier le build ; la relance dans le même worktree vérifie que la boucle test/fix pourra relancer la commande, même après un build), et rend un extrait utile de la sortie (erreurs et résumé, sans le bruit). Trois tentatives au plus par projet. Le diagnostic distingue une commande cassée (exécutable introuvable, mauvaise version, module manquant) de tests rouges sur la branche par défaut (ligne de base), qui ne bloquent pas la config. Avant exécution, une commande est refusée si elle installe quelque chose globalement (sudo, gestionnaires de paquets du système, `npm -g`, pip du système, installation de versions par un gestionnaire…), écrit hors du worktree ou touche au remote (règles du garde-fou, § 11).
- **Commandes idiomatiques** : le sous-agent préfère la commande du gestionnaire de versions (`nvm exec 22`, `uv run --python 3.11`, `mise exec node@22 --`…) à un bricolage de chemins (liste d'un dossier de versions, chemin complet d'une version précise).
- **Fichiers ignorés à copier** : `worktreeInclude` désigne les fichiers ignorés par git nécessaires pour lancer les tests **et l'application** en local (config d'environnement locale, secrets de dev, certificats…). Les phases `review` et `ui-captures` lancent l'application (amendement 4) : un `.env` dont la CI se passe peut leur être indispensable. Ces fichiers n'existent pas dans le worktree que lisent les agents : l'outil `list_local_ignored_files` donne les **noms** des fichiers ignorés présents dans le checkout local (jamais leur contenu), sans les dossiers de dépendances, de build et de cache, avec une limite de 150 entrées. Il signale le pendant ignoré de chaque fichier d'exemple versionné (`*.example`, `*.sample`, `*.template`, `*.dist` : `.env` pour `.env.example`), proposé en priorité.
- **Environnement des commandes** : une seule fonction (`projectCommandEnv`) construit l'environnement de toutes les commandes du projet : setup, build et test des tickets, vérification de `init`, sondes de version et sessions agent. Elle retire les traces du gestionnaire de paquets qui a lancé SprintSaver : variables `npm_*` (dont `npm_config_prefix`, qui empêche nvm.sh de se charger), `INIT_CWD`, `NODE` et `COLOR` d'un script npm, variables de yarn, et entrées ajoutées au PATH (`node_modules/.bin` de SprintSaver et de ses parents, `node-gyp-bin`). Lancé par `npm run dev` ou par le binaire global, SprintSaver produit donc la même config, et `init` vérifie dans l'environnement où tourneront les tickets.
- **Permissions** : les agents n'ont que Read, Glob et Grep, limités par un hook au worktree de la branche par défaut (et aux dossiers temporaires), plus l'outil Agent pour l'agent principal ; ni Bash ni écriture. Ils ne lisent donc pas les fichiers ignorés du checkout local, qui peuvent contenir de vrais secrets. Ils n'exécutent rien eux-mêmes et n'écrivent jamais sur GitLab.
- **Validation humaine** : le code affiche la proposition complète, avec le résultat de la dernière vérification réelle (celui de l'orchestrateur fait foi, pas le récit de l'agent) et les prérequis. L'utilisateur valide, modifie un champ, relance la vérification, ignore le projet ou annule tout. Les labels manquants et la config ne sont écrits qu'après validation, par le code déterministe.
- **Repli** : si l'agent échoue (claude absent, session en erreur, sortie invalide après une relance), la détection simple et les questions champ par champ reprennent. `--no-agent` force ce repli.
- **Mode non interactif** : `--yes` accepte les propositions sans question (valeurs existantes ou par défaut pour les parties déterministes ; les projets suivis non cités restent inchangés) ; `--dry-run` n'écrit rien sur GitLab ni dans la config de SprintSaver et affiche la config, ou l'écrit dans `--output`.
- **Config** : `toolchain` (optionnel) garde, par projet, les versions exigées, leur source et la façon dont les commandes les fixent. Le moteur ne le lit pas. Les modèles se surchargent par `models.init` (agent principal, Sonnet par défaut) et `models.detect-commands` (Opus par défaut).

### Conséquences

- **Positives** :
  - les commandes de la config ont tourné au moins une fois sur la machine avant le premier ticket ;
  - une version de runtime exigée par le projet est fixée dans la commande, et une mise à jour du runtime système ne la change pas ;
  - un prérequis manquant est signalé à `init`, pas découvert par un ticket bloqué ;
  - `init` se teste et s'automatise (`--yes`, `--dry-run`).
- **Négatives** :
  - `init` prend plusieurs minutes par projet (session, setup et tests réels) et consomme du quota Claude ;
  - la vérification exécute les commandes du dépôt sur le poste, comme le setup d'un ticket : même confiance faite au dépôt ;
  - les sondes et la politique d'installation reposent sur des listes (outils, gestionnaires de versions, commandes d'installation) à compléter pour les toolchains moins courantes ;
  - un gestionnaire de versions qui installe à la volée une version absente (`mise exec`, par exemple) n'est pas bloqué par la politique : le prompt demande de n'utiliser que des versions déjà installées ;
  - les noms des fichiers ignorés du checkout local (pas leur contenu) sont envoyés au modèle ;
  - le diagnostic « ligne de base rouge » est une heuristique sur la sortie des lanceurs de tests ; l'agent la confirme ou la corrige, et l'utilisateur voit l'extrait.

## Amendement 6 — Base consultée avant la relance, logs des jobs dans les blocages (2026-11-24)

- **Statut** : accepté. Modifie la boucle CI du § 7.6.

### Contexte

Sur un ticket réel, les jobs `db`, `ops-service` et `edge-functions` échouaient aussi sur la branche par défaut. La relance a coûté 21 minutes de pipeline avant que l'outil ne regarde la base et ne bloque. Le commentaire de blocage et le résumé de phase lu par la rétro ne donnaient que les noms des jobs : ni l'humain ni la rétro ne pouvaient distinguer une panne d'infrastructure d'une commande locale incomplète.

### Décision

- **Avant la relance**, l'outil lit le dernier pipeline terminé de la branche par défaut. S'il est rouge et qu'au moins un job en échec sur le ticket échoue aussi sur la base (même nom, pipelines aval compris), il **coupe sans relancer** : blocage « CI de `<branche>` cassée », comme au § 7.6, avec la liste des jobs communs. Une relance de ces jobs échouerait presque sûrement, et la base rouge bloquerait ensuite le ticket.
- Sinon (base verte, aucun job commun, jobs de la base illisibles), la boucle reste celle du § 7.6 : relance unique, puis contrôle de la base, puis `ci-fix`.
- **Logs** : le log de chaque job en échec est lu une fois. Un extrait utile (erreurs et fin, sans le bruit) figure dans le résumé de la phase CI, lu par la rétro, et dans les commentaires de blocage CI (base cassée, plafond d'itérations), un bloc repliable par job.

### Conséquences

- **Positives** : une base cassée sur les mêmes jobs coûte un pipeline au lieu de deux ; le blocage et la rétro disent pourquoi les jobs échouent.
- **Négatives** :
  - un job instable qui échoue aussi sur la base n'est plus relancé : le ticket est bloqué alors qu'une relance aurait pu passer ;
  - la comparaison se fait sur le nom du job : un job renommé entre la base et le ticket n'est pas reconnu ;
  - un extrait de log (jusqu'à 1 500 caractères par job) est posté sur le ticket : un secret imprimé par un job y serait visible, comme dans le log du job lui-même.

## Amendement 7 — Reprise sans CI verte, outils des sessions, recette de lancement, textes courts (2026-11-24)

- **Statut** : accepté. Complète le § 7 (description de MR), le § 11 et le § 12.

### Contexte

Sur volunear#10, la CI de `main` était cassée : pour livrer quand même, l'utilisateur a modifié le fichier d'état à la main. Les sessions recevaient une cinquantaine d'outils intégrés (Workflow, RemoteTrigger, CronCreate, WebSearch…) que le garde-fou ne contrôle pas, soit environ 25 000 tokens de contexte fixe par session. Les reviews n'ont pas pu lancer l'application, et la session de captures a passé une vingtaine de tours à trouver comment le faire, savoir perdu en fin de session. Enfin, la description de MR faisait plusieurs écrans (critères avec la raison de chaque preuve, un paragraphe par test, hypothèses développées) et le commentaire de prise en charge 8 000 caractères. Un échec du setup postait 4 000 caractères de sortie brute sur une ligne.

### Décision

- **`run <projet>#<iid> --accept-ci`** : pour un ticket bloqué par la boucle CI (base cassée, plafond, pipeline annulé ou trop long, marqué `blockedByCi`) ou interrompu pendant la CI. Pas de nouvelle analyse : la boucle CI accepte le HEAD poussé sans attendre de pipeline, pour tout ce passage (y compris après un rebase), puis la livraison suit son cours. La MR porte « CI rouge acceptée manuellement » dans « À vérifier ». Un worktree supprimé depuis le blocage est recréé. Les commentaires de blocage CI donnent la commande. Refusé pour tout autre état.
- **Outils des sessions** (§ 11) : liste blanche des outils intégrés, `Bash`, `Read`, `Edit`, `Write`, `Glob`, `Grep`, `ToolSearch` (chargement des outils MCP différés du navigateur). Les outils MCP de SprintSaver et la sortie structurée s'y ajoutent.
- **Recette de lancement** : la session de captures rend le contenu à jour de la section « Captures d'écran » du skill projet quand elle a appris quelque chose. L'orchestrateur en tire `runs/<projet>-<iid>/launch-recipe.patch` (fichier créé depuis le gabarit s'il n'existe pas), que l'utilisateur relit et applique comme le patch de rétro.
- **Description de MR**, lisible d'un coup d'œil :
  ```
  Closes #<iid>
  <résumé : 2 à 4 puces d'une ligne, dont « À vérifier » si utile>
  ## À vérifier          (CI acceptée, CI non exécutée, jobs instables ; absent sinon)
  ## Captures / ## Changements d'API et de données (amendement 3, notes d'une phrase)
  ## Critères : <prouvés>/<testables> prouvés
  - [ ] <critère ouvert> — non prouvé : <raison> | à vérifier à la main : <raison>
  <details> Critères prouvés : - [x] <critère> → `<test>` </details>
  ## Tests
  - `<fichier>` : N ajoutés, M modifiés
  <details> Hypothèses </details>  <details> Nits restants </details>
  ```
  Les textes longs sont coupés (critère 140 caractères, raison 160, note 200) ; le détail reste dans le ticket, le diff et l'état.
- **Commentaires** : prise en charge sur une ligne (type, critères testables, branche), résumé, critères non testables ; plan, hypothèses et précédents repliés. Livraison : lien de la MR et score de preuve, sans redire le résumé. Blocage : cause, détails, extrait de sortie ou de logs, puis une ligne branche · MR · relance.
- **Échec d'une commande du projet** (setup) : cause courte (« setup du projet en échec (code 1) »), la commande, et un extrait utile de la sortie en bloc de code (sans le bruit des gestionnaires de paquets). L'extrait suit aussi le motif de blocage dans l'état, lu par `run`, `status` et la rétro.
- **Skills de rédaction** : résumé de l'analyse en 2 ou 3 phrases sans valeurs internes, hypothèses d'une ligne, nits en une ou deux phrases, résumé de MR en puces.

### Conséquences

- **Positives** : livrer malgré une CI cassée ne demande plus d'éditer l'état ; les sessions ne voient que leurs outils ; la manière de lancer l'application s'accumule dans le skill projet ; la MR et les commentaires se lisent en quelques secondes.
- **Négatives** :
  - `--accept-ci` livre du code qu'aucun pipeline n'a validé : la mention dans la MR est le seul signal ;
  - un outil intégré utile qui apparaîtrait dans une version future de Claude Code n'est pas offert tant qu'il n'est pas ajouté à la liste ;
  - le relecteur doit ouvrir les blocs repliés pour voir les preuves détaillées et les hypothèses ;
  - les patchs de recette, comme ceux de la rétro, restent à appliquer à la main.

## Amendement 8 — Pilotage depuis GitLab par commandes `/saver` (2026-11-25)

- **Statut** : accepté. Complète les § 3, § 4 et § 12. Lève le report du « rework » (hors périmètre v1) pour les MR livrées.

### Contexte

Tout ce qui sortait du déroulé nominal passait par le terminal : relancer un ticket bloqué demandait de remettre le label, livrer sans CI verte un `run --accept-ci`, retoucher une MR un retour au poste. Les décisions se prennent pourtant dans GitLab, là où arrivent les blocages et les retours de review.

### Décision

- **Commandes en commentaire** du ticket ou de la MR, à raison d'une par ligne qui commence par `/saver` (casse indifférente). Les lignes dans un bloc de code, une citation ou au milieu d'une phrase, et tout commentaire signé de l'outil, sont ignorés : les commentaires de l'outil citent ses commandes en code sans les déclencher. Une consigne libre peut suivre la commande et courir jusqu'à la ligne vide.
- **Autorisation** : l'utilisateur de l'outil (`gitlab.username`) et `commands.allowedUsers`. Tout autre auteur reçoit la réaction ⛔ et rien n'est exécuté. L'allowlist de `auto::ready` reste hors périmètre : elle ne couvre que les commandes.
- **Lecture** : `watch` lit les commentaires nouveaux des tickets suivis (états non livrés, livrés depuis moins de 14 jours avec leur MR, tickets en file) à chaque cycle, et en arrière-plan toutes les `commands.livePollSec` (30 s) pendant un traitement ou l'attente, qu'une commande lue interrompt. Le curseur de lecture et les options demandées avant la prise en charge sont dans `~/.sprintsaver/commands.json`, pas dans l'état du ticket que le moteur réécrit pendant le traitement. Le curseur avance tout de suite après une commande : un crash ne la rejoue pas.
- **Retour** : ✅ ou ❌ sur le commentaire, et une réponse sur le ticket (ou la MR) quand il y a quelque chose à dire (refus, `status`, `help`, options).
- **Commandes** :

  | Commande | Effet |
  |---|---|
  | `status`, `help` | état du ticket (comme le commentaire de statut, plus la cause du blocage), liste des commandes |
  | `retry [consigne]` | reprend un ticket bloqué comme la remise du label, la consigne étant transmise aux sessions |
  | `retry analyse\|tests\|code\|review\|ci [consigne]` | repart de cette phase sur la branche et le worktree existants ; refusé si le ticket n'a pas atteint la phase (`engine/resume.ts`) |
  | `skip ci` | équivalent de `run --accept-ci` |
  | `skip review` | tient le HEAD pour relu entre les tests verts et la livraison ; la MR le signale |
  | `plan`, `go [consigne]` | `plan` : pause après l'analyse, plan publié ; `go` reprend (et reprend aussi un ticket mis en pause par `stop`) |
  | `stop`, `abort` | pause après la phase en cours / session interrompue ; le ticket n'est plus repris avant `go` |
  | `fix [consigne]` | sur un ticket livré : retouche la MR (voir ci-dessous) |
  | `next` | passe le ticket en tête de la file |
  | `opus`, `budget <durée>`, `no-chrome` | options du ticket : Opus pour toutes les phases, durée maximale propre au ticket, sessions sans Chrome |
  | `restart confirm` | supprime branche, worktree et état, remet le label ; sans `confirm`, demande confirmation |

- **Ticket en cours de traitement** : le service n'écrit jamais son état. Seuls `stop`, `abort`, `status` et `help` s'appliquent ; les autres reçoivent ❌ et la phase atteinte. Pour un ticket à l'arrêt, une commande pose `resumeRequest` (retry, skip, fix) ou une option dans l'état ; le moteur la consomme à son prochain passage (`process`), `nextTicket` reprenant tout état à reprendre, y compris bloqué ou livré s'il porte une demande. Une pause (`pause`) exclut le ticket de la reprise automatique.
- **Reprise sur réponse** : un blocage faute d'information (`blockedNeedsInfo`) reprend dès qu'un commentaire de l'auteur du ticket ou d'un utilisateur autorisé suit le blocage, sans commande ni label. La date du blocage (`blockedAt`, posée avant son commentaire) sert de référence, et tous les commentaires postérieurs comptent, pas seulement les nouveaux : une réponse lue pendant la rétro relance le ticket à la fin du traitement. La relance réveille la boucle comme une commande. L'analyse refaite lit la réponse avec les autres commentaires.
- **Retouche de MR (`fix`)** : phase `rework` (Opus, skill `skills/phases/rework`). La session reçoit les fils de discussion non résolus de la MR (fichier, ligne, commentaires) et la consigne. L'orchestrateur commite, relance tests, review du delta, push et CI, puis répond dans chaque fil, résout ceux corrigés (`fixed`), laisse ouverts ceux contestés ou en question, et commente la MR. La description de la MR n'est pas réécrite (captures conservées). Un blocage garde la retouche (`state.rework`) : `retry` la reprend, `skip ci` la livre.
- **Commentaire de statut** : un commentaire du ticket, créé à la première phase et mis à jour en place (étapes, compteurs, temps, MR, commande utile), recréé s'il a été supprimé. Les commentaires qui doivent notifier (prise en charge, blocage, livraison) restent des commentaires distincts.
- **Textes** : les commentaires de blocage proposent la commande (`/saver retry`, `skip ci`, `skip review`), celui de livraison `/saver fix`, celui de prise en charge en mode plan `/saver go`.

### Conséquences

- **Positives** : tout le cycle (relance, dérogation, pause, retouche) se pilote depuis GitLab, sans terminal ; la MR livrée n'oblige plus à corriger à la main.
- **Négatives** :
  - la latence d'une commande va jusqu'à `livePollSec` (30 s) ; le coût en appels GitLab croît avec le nombre de tickets suivis (deux lectures de commentaires par ticket et par passage) ;
  - un commentaire écrit par le compte de l'outil sans la signature (ou un humain qui partage ce compte) est une commande ;
  - `skip review` et `skip ci` livrent du code non relu ou sans pipeline vert : la mention dans la MR est le seul signal ;
  - `stop` n'interrompt pas une phase en cours (une session agent finit), `abort` perd le travail de la session interrompue ;
  - `restart confirm` supprime la branche distante : les MR ouvertes sur cette branche ne survivent pas.
- **Reste hors périmètre** : labels-boutons (`auto::retry`…), commande `start` sur un ticket sans label, reprise des commentaires de MR sans commande.

## Amendement 9 — Personnalisation par plugins, réglable avec son propre Claude (2026-11-30)

- **Statut** : accepté. Complète les § 9, § 10 et § 12.

### Contexte

Pour personnaliser SprintSaver, il faut aujourd'hui modifier le dépôt de l'outil : skills, `skills/projects/<projet>.md`, patchs de rétro appliqués avec `git apply` dans ce dépôt. C'est impossible avec une installation npm, et cela mélange les réglages de l'utilisateur avec le code de l'outil. L'agent Claude Code de l'utilisateur ne sait pas non plus ce que SprintSaver permet de régler.

Herdr sert de modèle : l'outil marche sans config, un plugin est un dossier avec un manifeste, un fichier local l'emporte sur celui fourni, et `herdr --skill` donne à l'agent de l'utilisateur le mode d'emploi de l'outil.

### Décision

- **Un plugin = un dossier** `~/.sprintsaver/plugins/<id>/` avec un manifeste `sprintsaver-plugin.yaml`. Il est actif dès qu'il est installé. Un champ `projects` facultatif le limite à certains projets. Le dossier `~/.sprintsaver/` lui-même est un plugin implicite (`user`) : ses `skills/` s'appliquent sans manifeste.
- **Quatre points d'extension**. Chacun se branche sur un mécanisme du moteur qui existe déjà ; aucune nouvelle boucle :

  | Point | Effet | Branché sur |
  |---|---|---|
  | `skills/` | même arborescence que `skills/` de l'outil ; un fichier **remplace** celui de l'outil (`mode: replace` en frontmatter) ou **s'y ajoute** (défaut) | sélection des skills (`agent/skills.ts`) |
  | `checks` | commandes lancées dans le worktree avec la commande de test (lint, typecheck…) ; un échec part en correction comme un test rouge | boucle tests (`steps/tests.ts`), compteur `testFix` |
  | `reviewers` | sessions de review en plus, chacune avec son skill (sécurité, accessibilité…) ; leurs findings bloquants partent en `review-fix` | boucle review (`steps/review.ts`), compteur `review` |
  | `events` | commande lancée sur `ticket.picked`, `ticket.blocked`, `ticket.delivered`, `mr.reworked`, avec l'événement en JSON sur l'entrée standard ; ne bloque jamais (délai fixe, erreur journalisée) | fin d'étape et blocage (`run.ts`, `steps/block.ts`) |

  ```yaml
  # ~/.sprintsaver/plugins/acme.qualite/sprintsaver-plugin.yaml
  id: acme.qualite
  version: 0.1.0
  projects: [boutique]            # facultatif
  checks:
    - name: lint
      run: npm run lint
  reviewers:
    - name: sécurité
      skill: skills/reviewers/securite.md
  events:
    - on: ticket.delivered
      run: ./notifier.sh
  ```

- **Ordre des skills** : outil, puis plugins (ordre alphabétique des `id`), puis `user`. À chemin égal, le dernier `replace` gagne et les ajouts s'empilent. `skills/projects/<projet>.md` vit dans `~/.sprintsaver/skills/projects/`. La session de rétro travaille sur une copie des skills de l'utilisateur (`runs/<ticket>/retro-skills/`) : elle y valide son patch sans pouvoir écrire dans la config, l'état ou les skills, et lit ceux de l'outil sans les modifier ; ses patchs et ceux de la recette de lancement visent `~/.sprintsaver/skills/` et s'appliquent avec `sprintsaver skills apply <patch>`.
- **Détails du moteur** : les `checks` tournent aussi pour un projet `ci-only` (ce sont des commandes que l'utilisateur a choisi d'ajouter) ; un reviewer est une session `review` (mêmes outils, même sortie) qui reçoit en plus le skill de son angle, et ses findings sont préfixés de son nom.
- **CLI** :
  - `sprintsaver plugin list | new <id> | link <dossier> | install <url git> | remove <id>`. `install` affiche le manifeste et demande confirmation ;
  - `sprintsaver skills list | eject <chemin> | apply <patch>` : skills personnalisés ; copie d'un skill de l'outil (`mode: replace`, empreinte de l'original pour que `doctor` signale une copie dépassée) ; application d'un patch de rétro ;
  - `sprintsaver config default | check | path | schema` : la config complète commentée, générée depuis le schéma zod (descriptions `.describe()`) ; la validation de la config et des plugins ; l'emplacement ; le JSON Schema de la même source, pour l'autocomplétion dans l'éditeur ;
  - `sprintsaver skill [--install]` affiche ou installe dans `~/.claude/skills/sprintsaver/` un skill qui décrit les réglages, les plugins, les skills remplaçables, les commandes `/saver` et comment valider (`config check`, `plugin list`). L'utilisateur peut alors demander à son Claude « ajoute un lint avant la review » ou « coupe les captures sur ce projet ».
- **Garde-fous inchangés** : les `checks` et `events` sont des commandes de l'utilisateur, lancées avec l'environnement des commandes du projet (`process-env.ts`), comme `testCommand`. Les sessions des `reviewers` ont les mêmes outils et le même garde-fou qu'une review. Seul l'orchestrateur écrit sur GitLab et pousse : un plugin ne reçoit aucun jeton.

### Conséquences

- **Positives** : l'outil se personnalise sans toucher à son code ; un plugin se partage par un dépôt git ; l'agent de l'utilisateur sait régler l'outil ; les points d'extension réutilisent les boucles et plafonds existants.
- **Négatives** :
  - comme chez Herdr, les plugins tournent avec les droits de l'utilisateur, sans sandbox ; seule la confirmation à l'installation protège ;
  - un skill remplacé ne suit plus les évolutions de celui de l'outil (`skills eject` note l'empreinte de l'original, `doctor` signale l'écart) ;
  - les skills projet écrits dans `skills/projects/` du dépôt de l'outil sont encore lus, comme couche de l'outil, mais la rétro ne les voit plus : à déplacer dans `~/.sprintsaver/skills/projects/` ;
  - un `check` lent ou instable rallonge chaque itération de tests.
- **Hors périmètre** : étapes agent arbitraires (nouvelle phase avec son propre schéma de sortie), place de marché, plugins écrits en TypeScript chargés dans le processus.

## Amendement 10 — Cases des commentaires, ticket sans case (2026-12-03)

- **Statut** : accepté. Modifie le § 5.

### Décision

- **Sources** : les critères sont les cases de la description, puis celles des commentaires dans l'ordre chronologique. Les commentaires signés de l'outil sont ignorés, de même qu'une case dont le texte est déjà vu. Les index se suivent : ceux de la description restent ses index propres.
- **Ticket sans case** : l'analyse a lieu quand même, sans critère, à partir du texte du ticket. Seules les questions bloquantes de l'analyse mettent le ticket en *bloqué*.
- **Cochage** : seules les cases de la description sont cochées à la livraison. Celles des commentaires appartiennent à leurs auteurs et restent telles quelles.

### Conséquences

- **Positives** : un critère ajouté en commentaire est pris en compte ; un ticket court ne bloque plus pour une question de forme.
- **Négatives** : sans case, aucun critère n'est prouvé par un test dédié (pas de phase d'écriture des tests, pas de vérification des critères) ; une case prouvée venue d'un commentaire n'est pas cochée sur GitLab.

## Amendement 12 — GitHub comme forge (2026-12-17)

- **Statut** : accepté. Étend les § 4, 9 et 11 et les amendements 1, 2, 3 et 5 à GitHub. (L'amendement 11 est réservé à l'interface de suivi, en cours de revue.)

### Contexte

Des projets suivis vivent sur GitHub : tickets en issues, revue en pull requests, CI en GitHub Actions. Le moteur ne dépend que du port de la forge (`GitLabApi`, `src/contracts.ts`) ; c'est donc une deuxième implémentation de ce port, pas un deuxième moteur.

### Décision

- **Une forge par config** : `forge: { kind: gitlab | github, url, username, userId }` remplace `gitlab:`. Une ancienne section `gitlab:` est migrée au chargement (`kind: gitlab`) et réécrite au format `forge` à la sauvegarde suivante. Suivre à la fois des projets GitLab et GitHub demande deux `SPRINTSAVER_HOME`.
- **Connexion par gh** (comme glab, amendement 2) : le jeton est lu à la demande par `gh auth token --hostname <hôte>` et gardé en mémoire ; aucun jeton dans la config. `sprintsaver init` propose `gh auth login --hostname <hôte> --scopes workflow`. git s'authentifie en Basic `x-access-token:<jeton>` (GitLab : `oauth2`). Scopes : `repo` est requis, `workflow` est nécessaire pour pousser une modification de `.github/workflows/` (doctor avertit s'il manque) ; un jeton à grain fin n'expose pas ses scopes, doctor le signale sans échouer.
- **Instances** : github.com (API `api.github.com`), GitHub Enterprise Cloud à résidence des données (`<sous-domaine>.ghe.com` → `api.<sous-domaine>.ghe.com`) et GitHub Enterprise Server (`<instance>/api/v3`, `/api/graphql`).
- **Correspondances du port** :
  - ticket = issue (les PR sont exclues des listes), MR = pull request, `iid` = numéro ;
  - statuts : labels seulement, GitHub n'a pas de statut natif d'issue hors Projects ; `init` ne propose donc que des labels ;
  - brouillon : PR draft ; si le dépôt les refuse (dépôt privé d'un compte gratuit, 422), PR ordinaire au titre préfixé « Draft: », retiré au passage en Ready (`markPullRequestReadyForReview` en GraphQL sinon) ;
  - assignation par login (`MrPatch.assignees` porte id et username, GitLab assigne par id) ;
  - fils de review : fils de la PR lus, répondus et résolus par GraphQL ; commentaires de MR = conversation de la PR ;
  - réactions : correspondance vers les huit réactions GitHub ;
  - précédents : `closedByPullRequestsReferences` ; tickets liés : parent et sous-issues (GraphQL), liste vide si indisponible ;
  - images du ticket : sources du HTML rendu par GitHub (URL signées des pièces jointes d'un dépôt privé) ; le jeton n'est envoyé qu'aux hôtes GitHub ;
  - captures (amendement 3) : pas d'API de pièces jointes ; l'orchestrateur commite les images sur une branche orpheline `sprintsaver/captures` (API Git Data, sans workflow donc sans CI) et les lie par leur adresse épinglée au commit.
- **CI = GitHub Actions** : le « pipeline » d'un commit est l'ensemble des runs dont `head_sha` est ce commit, un par workflow et par événement. Il est fini quand tous les runs le sont, constaté sur deux relevés identiques consécutifs (un workflow déclenché par l'ouverture de la PR peut apparaître après un premier run fini). Pas de workflow actif, ou aucun run dans le délai d'apparition : pas de CI. Jobs en échec nommés « <workflow> › <job> » ; relance par `rerun-failed-jobs`, puis attente d'une nouvelle tentative. `ciSource` n'a pas d'effet. Un job qu'aucun runner ne prend n'est pas détecté : le plafond d'attente de la CI s'applique.
- **Sessions** : le serveur MCP en lecture seule s'appelle `github` (mêmes outils : `search_issues`, `get_issue`, `get_issue_closing_mrs`, `get_mr_diff`). Le préambule précise que « MR », « pipeline » et « job » des skills désignent la PR et GitHub Actions. Le garde-fou refuse aussi `gh` et les appels réseau vers `github.com`, `api.github.com` et `*.ghe.com` (pas les contenus bruts publics).
- **Textes** : les commentaires postés, le commentaire de statut, les réponses aux commandes et la bannière de description disent « PR » sur GitHub. Les skills restent écrits avec le vocabulaire GitLab.
- **Type du ticket** : à défaut de label, les types d'issue GitHub `Bug` et `Feature` donnent le type (en plus d'`incident` sur GitLab).

### Conséquences

- **Positives** : le même moteur, les mêmes skills et les mêmes commandes `/saver` sur les deux forges ; la logique propre à chaque forge reste dans `src/gitlab/` et `src/github/`, le choix dans `src/forge/connect.ts` et `src/app.ts`.
- **Négatives** :
  - gh devient une dépendance pour les projets GitHub ;
  - les captures ajoutent une branche `sprintsaver/captures` au dépôt ;
  - un dépôt privé sur un compte gratuit n'a pas de PR draft : la PR est ouverte tout de suite, signalée par son titre ;
  - le nom `GitLabApi` du port et le champ `deps.gitlab` sont gardés pour limiter le bruit du changement : ils désignent la forge.

## Amendement 13 — Niveaux d'effort (2026-12-18)

- **Statut** : accepté. Modifie le § 8 (plafonds), le § 9 (modèles), le § 12 (config) et les amendements 3, 4 et 9 (étapes facultatives).

### Contexte

Tous les tickets coûtaient le même prix : Opus pour presque toutes les phases, une review, les reviewers des plugins, les captures, la rétro et les mêmes plafonds, qu'il s'agisse d'une coquille dans un libellé ou d'une refonte. Les leviers existaient mais étaient éparpillés (`models.<phase>`, `limits.*`, effort du SDK codé en dur dans le runner, `retro.enabled`, `screenshots.enabled`, option `opus`) et ne se réglaient pas par ticket.

### Décision

- **Trois niveaux** : `low`, `medium`, `high`. Un niveau fixe, en un seul endroit (`src/config/effort.ts`), tout ce qui fait varier le coût d'un ticket :
  - par phase agent, le **modèle** et l'**effort de raisonnement** du SDK (`low` à `max`) ;
  - les **étapes facultatives** : nombre de sessions de review générale indépendantes à chaque passe (`reviewSessions`), reviewers des plugins, captures avant/après, Claude in Chrome, rétro ;
  - les **plafonds** : itérations test/fix, review et CI, durée maximale, tours par session.
- **Valeurs de l'outil** :

  | | `low` | `medium` | `high` |
  |---|---|---|---|
  | Jugement : analyse, review, vérification des critères | Opus `medium` (analyse), `high` | Opus `xhigh` | Opus `xhigh` |
  | Code : write-tests ; implement, rework | Sonnet `medium` ; `high` | Opus `medium` ; `high` | Opus `high` ; `xhigh` |
  | Corrections : test-fix, review-fix ; ci-fix, rebase-fix | Sonnet `medium` | Sonnet `high` ; Opus `medium` | Opus `medium` ; `high` |
  | Rédaction et outils : mr-writeup, ui-captures, retro | Sonnet `low` à `medium` | Sonnet `medium` à `high` | Sonnet `high` |
  | Sessions de review par passe | 1 | 1 | 2 |
  | Reviewers des plugins, captures, Chrome, rétro | non | oui | oui |
  | Plafonds test/fix · review · CI | 3 · 2 · 2 | 5 · 3 · 3 | 8 · 5 · 4 |
  | Durée · tours par session | 90 min · 100 | 180 min · 150 | 300 min · 250 |

- **Modèle et effort selon le rôle de la phase** (`PHASE_GROUPS`, `PHASE_SESSIONS`). Deux questions décident : l'erreur de la phase est-elle rattrapée en aval (tests, review, CI) ? La phase consomme-t-elle beaucoup de tours, sur lesquels le prix d'un modèle fort et de la réflexion se multiplie ?
  - **Jugement** (analyse, review, verify-criteria) : sessions courtes. L'analyse fixe le plan et les critères de tout le ticket, la review est la dernière barrière avant l'humain, la vérification décide des cases cochées. Opus à tous les niveaux, `xhigh` dès `medium`. En `low`, Opus relit donc le code écrit par Sonnet, ce qui croise aussi les angles morts des deux modèles.
  - **Code** (write-tests, implement, rework) : l'essentiel des tours d'un ticket, vérifié ensuite par les tests et la review. Sonnet en `low`, Opus `high` en `medium` ; `xhigh` réservé à `high`. L'écriture des tests suit la consigne de test que l'analyse a rédigée pour chaque critère, et la vérification indépendante rejette un test creux : un cran sous le code à chaque niveau.
  - **Corrections** : un test rouge ou un finding dit quoi corriger, et le correctif repasse par les tests et la review : Sonnet jusqu'à `medium`, Opus `medium` en `high` (`test-fix`, `review-fix`). La CI (vert en local, rouge sur le runner, logs tronqués) et les conflits de rebase (intention des deux côtés) demandent un vrai diagnostic : Opus dès `medium`, en `medium` puis `high`.
  - **Rédaction et outils** (mr-writeup, ui-captures, retro) : écrire, piloter le navigateur, résumer. Sonnet à tous les niveaux ; l'humain relit la MR et le patch de rétro.

  Par rapport au comportement d'avant cet amendement (Opus `high` pour toutes ces phases), `medium` passe l'analyse, la review et la vérification en `xhigh`, `write-tests`, `ci-fix` et `rebase-fix` en Opus `medium`, et `test-fix` et `review-fix` sur Sonnet `high` ; étapes et plafonds sont inchangés.
- **Choix du niveau d'un ticket** : son option (`/saver effort low|medium|high`, `sprintsaver run <projet>#<iid> --effort <niveau>`), sinon `effort` du projet, sinon `effort.default` (`medium`). L'option s'écrit comme les autres options du ticket (avant la prise en charge ou sur un ticket à l'arrêt, amendement 8) et reste pour les passages suivants. Le niveau est relu à chaque passage : `/saver effort high` puis `/saver retry` reprend un ticket bloqué au niveau au-dessus, avec ses plafonds.
- **Config** : `effort.levels.<niveau>` surcharge les valeurs de l'outil clé par clé (`phases.<phase>.model|effort`, `steps.*`, `limits.*`) ; seule la surcharge est écrite, et les valeurs de l'outil peuvent évoluer. `sprintsaver config effort` affiche le tableau effectif. `limits` ne garde que les délais d'attente (`commandTimeoutMin`, `ciTimeoutMin`) et `models` que les modèles de l'agent d'`init` (amendement 5).
- **Migration** : au chargement, `models.<phase>` et `limits.testFix|review|ci|maxDurationMin|maxTurnsPerSession` deviennent des surcharges de `medium` ; une valeur égale à celle de `medium` (une config écrite par `init` les recopiait toutes) est simplement retirée.
- **Interrupteurs globaux** : `screenshots.enabled`, `chrome.enabled` (avec `chrome.phases`) et `retro.enabled` coupent leur étape à tous les niveaux. Les options `opus` (modèle, pas l'effort) et `no-chrome` d'un ticket passent avant son niveau. `budget` remplace la durée maximale du niveau.
- **Moteur** : `TicketRun.effort` résout le profil ; `run.limits` rend les plafonds effectifs. Le moteur passe à chaque session ses réglages résolus (`AgentRunRequest.session` : modèle, effort, Chrome, tours) : le runner ne lit plus la config pour cela. Les findings des sessions de review d'une même passe sont réunis (doublons exacts retirés) avant `review-fix`.
- **Visibilité** : le commentaire de statut et `/saver status` affichent le niveau et ses plafonds. Un blocage sur un plafond (itérations ou durée) propose dans son commentaire `/saver effort <niveau au-dessus>` avant `/saver retry`, sauf au niveau `high`.

### Conséquences

- **Positives** : un ticket simple coûte une fraction d'un ticket `medium` ; un ticket délicat reçoit plus de review et de marge sans toucher à la config ; tous les réglages de coût se lisent dans un seul tableau.
- **Négatives** :
  - en `low`, la review tourne sans reviewer de plugin ni Chrome : un défaut visible seulement à l'écran ou dans l'angle d'un plugin peut passer ; les plafonds bas bloquent plus tôt (le commentaire propose alors de monter d'un niveau) ;
  - en `medium`, `xhigh` rend l'analyse, la review et la vérification plus longues qu'avant ; Sonnet sur `test-fix` et `review-fix`, et l'effort `medium` sur `write-tests`, `ci-fix` et `rebase-fix`, peuvent coûter une itération de plus sur un échec subtil ;
  - en `high`, deux sessions de review à chaque passe, delta compris, doublent le coût de la review ; leurs findings se recoupent sans être fusionnés au-delà des doublons exacts ;
  - les anciennes clés `models.<phase>` ne valent plus que pour `medium` ;
  - les modèles et efforts par phase sont des estimations raisonnées, pas des mesures : à ajuster sur les résumés de phase (tours, itérations, durées) et les rétros.
- **Hors périmètre** : niveau choisi par un label du ticket, niveau choisi par l'analyse, surcharge des niveaux par projet, escalade d'une phase de correction vers un modèle plus fort après un échec.

## Amendement 14 — Solution d'un précédent reprise par le code (2026-12-20)

- **Statut** : accepté. Modifie le § 7 (déroulé), le § 9 (précédents) et l'amendement 13 (étapes facultatives).

### Contexte

L'analyse cherchait déjà des précédents (§ 9) et jugeait chacun pertinent ou non. Ce jugement n'allait pas plus loin qu'une ligne du commentaire de prise en charge et du contexte des sessions : la référence et une raison, sans le diff. Quand un ticket fermé avait la même cause, l'implémentation devait redécouvrir sa solution, ou relire le diff de sa propre initiative. Rien ne distinguait un précédent sûr d'une ressemblance de titre, et rien ne permettait de revenir sur une solution reprise à tort.

### Décision

- **Quatre niveaux** au lieu d'un booléen : `same-fix` (même cause, même zone, diff lu, l'approche s'applique au code actuel), `doubt` (ressemblance non confirmée), `context` (conventions, piste écartée, fonctionnalité analogue), `none`. Chaque précédent déclare les MR (`mrs`) et commits (`commits`) qui portent sa solution, et `explicit` quand le ticket ou un commentaire le désigne comme la solution (« même correctif que #123 »).
- **Précédent explicite** : il devient `same-fix` sans vérification. L'humain qui l'a désigné fait autorité ; le repli ci-dessous rattrape une erreur.
- **Précédent douteux** : une session `precedent-check` (Opus, rôle Jugement) le vérifie juste après l'analyse, avec le diff de sa solution lu par l'orchestrateur : `same-fix` ou `context`, et un plan révisé si une solution est confirmée. Étape facultative `precedentCheck` des niveaux d'effort : coupée en `low`, active en `medium` et `high`. Sans elle, ou si la session échoue, ou sans verdict, le précédent reste du **contexte** : le ticket continue, la suite cherche la solution. Le ticket n'est jamais bloqué pour une question sur un précédent.
- **Solution reprise** : l'orchestrateur lit le diff des MR (API de la forge) et des commits (git) des précédents `same-fix`, retire lockfiles et fichiers générés, borne le tout (30 000 caractères) et le range dans `analysis.reuse`. Il entre dans le contexte de l'écriture des tests, de l'implémentation, des corrections, des retouches et de la review, sous « Solution à reprendre ». Le skill `implement` reprend l'approche en l'adaptant au code actuel et justifie tout écart ; la review compare le diff à cette solution. La rédaction de la MR, les captures et la résolution de conflits n'en reçoivent que la mention. Le commentaire de prise en charge l'annonce (« Solution reprise de #123 »).
- **Repli** : l'implémentation qui reprend une solution note son point de départ (`reuseStart` : commit et tests déclarés). Si la boucle des tests locaux qui la suit atteint le plafond test/fix, la solution est écartée au lieu de bloquer :
  - les précédents repassent en `context`, `analysis.reuseAbandoned` garde leur référence et le motif ;
  - l'arbre revient au point de départ par un commit `revert: écarte la solution de …` (l'historique n'est pas réécrit, aucun push forcé) ;
  - les tests déclarés reviennent à leur liste d'avant, le compteur test/fix repart de zéro ;
  - un commentaire le dit sur le ticket ; l'implémentation repart de zéro avec la consigne de ne pas reprendre la solution écartée.

  Un second plafond bloque comme avant. Une nouvelle analyse du même ticket (`retry analyse`) garde la solution écartée en contexte.
- **État** : un état écrit avant cet amendement est migré au chargement : un précédent `relevant` devient `context`, les autres `none`.

### Conséquences

- **Positives** : un bug déjà corrigé ailleurs, ou une régression d'un correctif passé, part directement de la bonne approche ; la review a une référence concrète ; une solution reprise à tort coûte au plus un plafond test/fix, sans blocage.
- **Négatives** :
  - en `medium` et `high`, une session de plus quand l'analyse doute ;
  - le diff transmis allonge le contexte de chaque phase de code et de la review (borné) ;
  - le repli ne joue que sur les tests locaux : en mode `ci-only`, ou si les tests passent et que la review ou la CI échouent, la solution reprise reste en place jusqu'aux plafonds habituels ;
  - les MR et commits lus sont ceux du projet du ticket : la solution d'un autre projet reste du contexte.
- **Hors périmètre** : recherche de précédents par similarité sémantique (toujours par mots-clés), précédents d'un autre projet, repli déclenché par la review ou la CI.

## Amendement 15 — Passage isolé d'un ticket (2026-12-21)

- **Statut** : accepté. Ajoute un mode à `sprintsaver run` (§ 11) ; déroge, pour ce seul mode, aux écritures sur le ticket des § 4 et 7 et des amendements 8 et 10.

### Contexte

Pour essayer SprintSaver sur un cas concret, sur un projet que l'équipe partage, il faut pouvoir traiter un ticket sans rien changer à ce que l'équipe voit : ni label (créé ou posé), ni statut, ni commentaire, ni case cochée. Seule la MR, produit de l'essai, doit apparaître. `run` écrivait sur le ticket comme `watch`, et le projet devait déjà être configuré, labels créés compris.

### Décision

- **`sprintsaver run --isolated <ticket>`**. Le ticket se désigne par `<projet>#<iid>` ou par son URL sur la forge (GitLab : `…/-/issues/<iid>` ou `…/-/work_items/<iid>` ; GitHub : `…/issues/<iid>`). L'URL doit viser l'instance de la config et un projet configuré.
- **Écritures retenues** : une enveloppe du port forge (`src/engine/isolated.ts`) ne transmet ni les labels (pose et retrait, donc aucun label créé par GitLab à la volée), ni les statuts, ni les commentaires du ticket et de la MR, ni le commentaire de statut, ni la description du ticket (cases), ni les réactions, réponses et résolutions de fils, ni les suppressions de branche. Le contenu des labels, statuts et commentaires retenus est écrit dans le journal du terminal ; les questions d'un blocage à l'analyse y apparaissent donc.
- **Écritures gardées** : branche poussée, MR Draft puis Ready assignée à l'utilisateur, relance de jobs CI, captures téléversées pour la description.
- **Description de MR** : « Ticket : <URL> » au lieu de « Closes #iid » ; le merge de la MR ne ferme pas le ticket. La forge ajoute quand même au ticket sa note système de mention.
- **Événements des plugins** : non lancés, leurs commandes pouvant écrire n'importe où. Checks et reviewers des plugins tournent normalement.
- **État rangé à part** (`$SPRINTSAVER_HOME/state-isolated`, `isolated: true` dans l'état) : `watch`, `status` et les commandes `/saver` ne le voient pas. Les options `/saver` en attente (`plan`…) ne sont pas consommées : une pause `plan` attendrait un `go` que personne ne lit. Relancer la même commande reprend un passage interrompu ou bloqué.
- **Un seul mode par ticket** : `run` sans `--isolated` est refusé sur un ticket qui a un passage isolé, et `--isolated` sur un ticket déjà traité normalement.
- **Projet pas encore configuré** : `run` donne la commande `init --dry-run --project <url> --output <fichier>` (aucun label créé, rien d'écrit sur la forge), puis `run --isolated --config <fichier> <url>`. `--config` vaut pour toute commande `run`.

### Conséquences

- **Positives** : un essai sur un vrai ticket ne laisse sur la forge que la branche, la MR et ses pipelines ; aucun réglage de la forge n'est nécessaire.
- **Négatives** :
  - personne ne voit l'avancement ni les questions sur le ticket : seul le terminal les montre ;
  - un blocage pour manque d'information ne se lève pas par une réponse sur le ticket : il faut compléter le ticket puis relancer la commande ;
  - sur GitHub, les captures passent toujours par la branche `sprintsaver/captures` (amendement 12) ;
  - un passage isolé et un passage normal du même ticket partagent le nom de branche et le dossier du worktree : d'où le refus d'un second mode.
- **Hors périmètre** : configuration du projet en mémoire au lancement (`init --dry-run` reste une étape séparée), mode isolé pour `watch`.

## Hors périmètre v1 (reporté)

- **Sécurité** : allowlist des personnes autorisées à poser `auto::ready`, sandbox Docker, défense contre l'injection de prompt via les tickets.
- **Rework automatique** : traitement des commentaires de review sur la MR sans commande. La retouche à la demande (`/saver fix`) est faite (amendement 8).
- Traitement de plusieurs tickets en parallèle.
- Index vectoriel pour la recherche de précédents.
- Webhook, service système ou déploiement serveur.
- Tests automatisés de l'outil lui-même.

## Notes d'implémentation (2026-11-23)

Précisions apportées pendant le développement de la v1. Elles ne changent aucune décision ci-dessus.

- **Binaire Claude** : le SDK lance le `claude` déjà installé chez l'utilisateur (`pathToClaudeCodeExecutable`, résolu via `SPRINTSAVER_CLAUDE_PATH`, puis le PATH, puis les emplacements usuels). Le binaire embarqué par le SDK n'est pas utilisé. Le processus est détaché du groupe du terminal : le premier Ctrl+C ne tue pas la session en cours. Les groupes de processus détachés (sessions `claude`, commandes de tests) sont tués à la sortie de SprintSaver. SIGHUP et SIGTERM valent un arrêt immédiat (sessions interrompues, état conservé) suivi de la sortie.
- **Schéma de sortie** : le JSON Schema généré par zod est nettoyé de sa clé `$schema`, que Claude Code refuse.
- **GitLab** : un client REST/GraphQL `fetch` typé remplace `@gitbeaker/rest`. Les POST ne sont rejoués que si la requête n'a certainement pas été envoyée.
- **Fichiers non versionnés** : ils sont copiés depuis `localCheckout` (le checkout habituel de l'utilisateur), sinon depuis le clone de référence. La liste vient du `.worktreeinclude` versionné.
- **Push forcé** : `--force-with-lease --force-if-includes`, ce qui exige git ≥ 2.30. Un commit humain poussé sur la branche n'est jamais écrasé.
- **Concurrence** : un verrou global `~/.sprintsaver/sprintsaver.lock` empêche `watch` et `run` de traiter le même ticket en parallèle.
- **Durée maximale** : elle est calculée sur le temps actif cumulé (`activeMs`), sans compter le temps où l'outil était arrêté.
- **Garde-fou** : en plus de § 11, il refuse `git commit` et `git rebase` dans le worktree, puisque c'est l'orchestrateur qui commite et rebase.
- **Preuves** : `verify-criteria` est relancé dès qu'une correction touche un test déclaré. Les cases sont cochées par index **et** par texte.
- **Banc d'essai** : `npm run e2e:local` lance le vrai moteur, le vrai git et de vraies sessions Claude sur un mini-projet, avec un GitLab simulé (`--ci-fail` pour exercer la boucle CI).
- **Reprise** : le ticket est lu avant le retrait du label, et le label est remis si l'état ne peut pas être enregistré. Un rebase resté arrêté par un crash est annulé avant la finalisation ou le blocage. Un HEAD non relu (correctif commité puis interruption) ou des preuves périmées déclenchent tests et review du delta avant tout push de la boucle CI et avant la rédaction de la MR. La livraison est découpée en sous-étapes persistées (`deliverySteps`), sautées à la reprise.
- **Rebase** : `rebaseContinue` refuse de continuer tant qu'un fichier contient des marqueurs de conflit ; c'est une tentative de résolution ratée.
- **watch** : un ticket en échec répété (hors blocage) est mis de côté 30 min, puis repris avec un compteur d'échecs à zéro.
