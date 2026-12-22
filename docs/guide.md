# Guide d'utilisation

Référence complète de SprintSaver : connexion à la forge, installation, commandes, niveaux d'effort, personnalisation. Présentation courte : [README](../README.md). Architecture du code : [architecture.md](architecture.md). Décisions : [ADR 0001](adr/0001-architecture-sprintsaver-v1.md).

## Prérequis

- Node.js ≥ 22 et git.
- Claude Code installé et connecté à ton compte (`claude` dans le PATH). **`ANTHROPIC_API_KEY` ne doit pas être défini** : le SDK passe par ton login Claude Code.
- La CLI de ta forge, connectée : **glab** pour GitLab, **gh** pour GitHub (voir ci-dessous). Une config suit une seule forge.
- Pour chaque projet, de quoi lancer ses tests en local (SDK, runtime, services). Sinon, déclare le projet en `testMode: ci-only`.

### Connexion GitLab : glab

SprintSaver ne stocke aucun jeton. Il utilise la connexion de glab : c'est glab qui la crée, la range (par défaut dans le trousseau du système) et la renouvelle.

```bash
brew install glab
glab auth login --hostname gitlab.com   # jeton (scope api) ou connexion web
```

Si glab n'est pas encore connecté, `sprintsaver init` propose de lancer `glab auth login` pour toi. SprintSaver relit ensuite le jeton auprès de glab à chaque démarrage, et ne le garde qu'en mémoire. Il sert pour l'API GitLab comme pour les push git. En cas de 401, SprintSaver le relit une fois auprès de glab, ce qui couvre un jeton de connexion web arrivé à expiration.

glab peut être connecté de deux façons :

| | Personal Access Token ou connexion web (défaut) | Project Access Token |
|---|---|---|
| **Où le créer** | Préférences utilisateur → Access tokens, ou `glab auth login --web` | Projet → Settings → Access tokens |
| **Réglages** | scope `api` | scope `api`, rôle **Developer** au minimum |
| **Périmètre** | tous tes projets suivis | un seul projet |
| **Auteur des MR et des pushs** | toi | le bot du projet |
| **Assignee des MR** | toi | toi : `init` te demande ton username GitLab |

- **Project Access Token** : `init` le détecte tout seul, car `GET /user` ne répond pas pour un bot. Il te demande alors ton username pour que les MR te soient assignées. glab ne garde qu'une connexion par hôte : avec un jeton de projet, tu ne suis donc qu'un projet par hôte GitLab.
- **Commits** : dans les deux cas, ils portent ton identité git (nom et email demandés par `init`).
- **Approbation** : avec un jeton de projet, la MR est ouverte par le bot. Tu peux donc l'approuver toi-même, même si le projet interdit l'approbation par l'auteur.

`sprintsaver doctor` vérifie que glab est installé et connecté, avec quel compte, et que chaque projet est accessible avec le scope `api`. Ce scope n'est pas lisible pour une connexion web : `doctor` émet alors un avertissement, pas une erreur.

### Connexion GitHub : gh

Même principe qu'avec glab (ADR, amendement 12) : SprintSaver relit le jeton de gh (`gh auth token`) et ne le garde qu'en mémoire.

```bash
brew install gh
gh auth login --hostname github.com --scopes workflow
```

- **Scopes** : `repo` (donné par défaut par `gh auth login`) pour les issues, les PR et GitHub Actions ; `workflow` pour pousser une modification de `.github/workflows/`. `gh auth refresh -s workflow` l'ajoute à une connexion existante. Un jeton à grain fin doit avoir Contents, Issues, Pull requests, Actions et Workflows en écriture.
- **Instances** : github.com, GitHub Enterprise Cloud (`<sous-domaine>.ghe.com`) et GitHub Enterprise Server.
- **Différences avec GitLab** : les statuts passent par des labels (pas de statut natif d'issue) ; la CI suivie est l'ensemble des workflows GitHub Actions du commit poussé ; les captures d'écran sont commitées sur une branche `sprintsaver/captures` du dépôt (GitHub n'a pas d'API de pièces jointes) ; un dépôt privé sur un compte gratuit n'accepte pas les PR brouillon : la PR est alors ouverte avec un titre préfixé « Draft: ».

`sprintsaver doctor` vérifie que gh est installé et connecté, avec quel compte, que chaque dépôt est accessible avec le droit de pousser, et les scopes `repo` et `workflow`.

## Installation

```bash
npm install
npm run build
npm link          # rend la commande `sprintsaver` disponible
sprintsaver init  # forge et connexion, choix des projets, config proposée et vérifiée par l'agent
sprintsaver doctor --smoke
```

Pour chaque projet, `init` lance un **agent de configuration** (ADR, amendement 5) qui propose toute la config du projet, en quelques minutes :
- **commandes de setup, build et test qui marchent sur ta machine** : un sous-agent relève les versions de toolchain exigées par le dépôt (CI, Dockerfile, `.nvmrc`, `.python-version`, `global.json`, manifestes, README…), les compare à ce que ta machine fournit, et écrit des commandes qui fixent la version au lieu de dépendre du runtime par défaut du PATH (de préférence avec un gestionnaire de versions déjà installé : mise, fnm, volta, nvm, pyenv, uv, sdkman…). Ce qui manque est listé en **prérequis**. SprintSaver **exécute réellement** ces commandes dans un worktree jetable de la branche par défaut (trois tentatives au plus) et distingue une commande cassée de tests déjà rouges sur la branche par défaut. Rien n'est installé globalement ;
- **checkout local** (d'où copier `.env` et dépendances), mode de test, pipeline surveillé, dossiers de dépendances, et **fichiers ignorés à copier** : ceux qu'il faut pour lancer les tests et l'application en local (config d'environnement, secrets de dev). L'agent n'en voit que les noms, jamais le contenu, et propose d'office le pendant d'un fichier d'exemple versionné (`.env` pour `.env.example`) ;
- **les trois statuts** (en cours, livré en review, bloqué), chacun sur un statut natif GitLab (GitHub n'en a pas) ou sur un label (`sprintsaver::en-cours`, `sprintsaver::en-review`, `sprintsaver::bloque` à créer si rien ne convient), et les labels `bug` et `feature`.

`init` affiche la proposition complète, avec le résultat de la vérification réelle et les prérequis. Tu valides, modifies un champ, relances la vérification ou annules. Les labels manquants (et `auto::ready`) ne sont créés, et la config écrite, qu'après validation. Les agents n'ont que la lecture du dépôt : ils n'exécutent rien eux-mêmes et n'écrivent jamais sur la forge. Si l'agent échoue, la détection simple et les questions champ par champ prennent le relais (`--no-agent` pour le forcer).

Sans question : `sprintsaver init --yes --project groupe/projet` accepte les propositions (`--project https://github.com/owner/repo`, ou `--forge github --project owner/repo`, pour GitHub). `--dry-run` n'écrit rien sur la forge ni dans la config et affiche la config produite (ou l'écrit dans `--output <fichier>`). Voir `sprintsaver init --help`. Relance `init` sur un projet quand ton environnement change (mise à jour d'un runtime, nouveau gestionnaire de versions) : ses commandes sont revérifiées.

La config est écrite dans `~/.sprintsaver/config.yaml`, sans aucun jeton. Elle reste modifiable à la main.

**Fichiers non versionnés (`.env`, config locale…).** Chaque ticket est traité dans un worktree neuf qui ne contient pas ces fichiers. SprintSaver les y copie :
- **quels fichiers** : ceux listés dans le `.worktreeinclude` versionné du dépôt (convention Claude Code, syntaxe `.gitignore`), sinon ceux de `worktreeInclude` dans la config ;
- **depuis où** : ton checkout habituel du projet si tu renseignes `localCheckout` (demandé par `init`), sinon le clone interne `~/.sprintsaver/repos/<projet>`. Les dossiers `cowDirs` (ex. `node_modules`) sont clonés en copy-on-write depuis la même source.

Git ≥ 2.30 est requis (`--force-if-includes`).

## Utilisation

| Commande | Effet |
|---|---|
| `sprintsaver watch` | Boucle continue : interroge la forge toutes les 2 min et traite un ticket à la fois. Un premier Ctrl+C arrête après la phase en cours, un second quitte immédiatement. |
| `sprintsaver run <projet>#<iid> [--effort low\|medium\|high]` | Traite tout de suite ce ticket, qu'il ait le label ou non. Utile pour mettre au point les skills. `--effort` fixe le niveau d'effort du ticket. Le ticket peut aussi se donner par son URL. |
| `sprintsaver run --isolated <url du ticket> [--config <fichier>]` | Essai sur un cas concret : seule la MR est produite. Aucun label, statut, commentaire ni case cochée sur le ticket : ce qui aurait été écrit s'affiche dans le terminal. La MR fait un lien vers le ticket sans le fermer au merge. Projet pas encore configuré : `sprintsaver init --dry-run --project <url du projet> --output <fichier>` (rien n'est écrit sur la forge), puis `--config <fichier>`. |
| `sprintsaver status` | Affiche le ticket en cours, les tickets bloqués (avec la raison), les livraisons récentes et la file d'attente. |
| `sprintsaver doctor [--smoke]` | Vérifie la config, git, glab ou gh et sa connexion à chaque projet, Claude Code et les plugins. Avec `--smoke`, lance une mini-session Claude. |
| `sprintsaver config \| plugin \| skills \| skill` | Personnaliser : voir plus bas. |

### Cycle de vie d'un ticket

1. Tu poses `auto::ready` sur un ticket. Ses critères d'acceptation sont les cases à cocher (`- [ ] …`) de la description et des commentaires ; sans case, l'analyse part du texte du ticket.
2. SprintSaver retire le label, passe le ticket « en cours » et l'analyse. Il commente son plan et son classement des critères (testables ou non). S'il trouve un ticket fermé qui avait la même cause, il reprend sa solution (le diff de sa MR) en l'adaptant ; un ticket qui le désigne (« même correctif que #123 ») suffit. Une ressemblance douteuse est vérifiée par une session dédiée, et une solution reprise qui ne fait pas passer les tests est écartée : le code repart de zéro.
3. Il écrit les tests (red), puis le code. Il boucle sur les tests jusqu'au vert, puis sur la review jusqu'à zéro finding bloquant.
4. Il pousse la branche `sprintsaver/<iid>-…` et ouvre une MR Draft, puis boucle sur la CI.
5. Il rebase sur la branche par défaut et rédige la MR. Si le changement touche l'interface, il lance l'application avant et après le ticket et met les captures côte à côte dans la MR ; s'il touche des données ou une API, il montre chaque contrat en diff avant/après.
6. Il passe la MR en Ready et te l'assigne, coche les critères prouvés sur le ticket et passe celui-ci « livré en review ».

Si un plafond est atteint, si une question bloque ou si la CI de la branche par défaut est cassée, le ticket passe « bloqué » avec un commentaire. Le worktree est conservé dans `~/.sprintsaver/worktrees/`. Pour relancer : **réponds `/saver retry`** en commentaire (ou remets `auto::ready`) ; SprintSaver reprend sur la branche existante. Pour une question posée par l'outil, ta réponse suffit.

Un commentaire de statut, mis à jour en place sur le ticket, montre l'avancement (étapes, niveau d'effort, compteurs, temps, MR).

### Niveaux d'effort : `low`, `medium`, `high`

Chaque ticket est traité à un niveau d'effort (ADR, amendement 13). Le niveau fixe, en un seul endroit, ce que le ticket coûte : modèle et effort de raisonnement de chaque phase, étapes facultatives et plafonds. `medium` est le niveau par défaut.

Chaque phase reçoit ce que son rôle justifie. Les sessions courtes de **jugement**, dont l'erreur se propage ou que rien ne rattrape (analyse, review, vérification des critères), restent sur Opus à tous les niveaux et passent en `xhigh` dès `medium`. Les sessions longues de **code** et les **corrections**, vérifiées ensuite par les tests et la review, tiennent sur Sonnet en `low` : c'est là que se concentrent les tours, donc les économies. L'écriture des tests suit la consigne de l'analyse et reste un cran sous le code ; la correction d'un test rouge ou d'un finding reste sur Sonnet en `medium`, celle de la CI ou d'un conflit passe sur Opus. La **rédaction** et les **outils** (MR, captures, rétro) restent sur Sonnet.

| | `low` | `medium` | `high` |
|---|---|---|---|
| Jugement : analyse, review, vérification des critères | Opus `medium`/`high` | Opus `xhigh` | Opus `xhigh` |
| Code : tests, implémentation, retouche | Sonnet `medium` pour les tests, `high` | Opus `medium` pour les tests, `high` | Opus `high` pour les tests, `xhigh` |
| Corrections : tests rouges, findings, CI, conflits | Sonnet `medium` | Sonnet `high` (Opus `medium` pour la CI et les conflits) | Opus `medium` (`high` pour la CI et les conflits) |
| Rédaction de la MR, captures, rétro | Sonnet | Sonnet | Sonnet |
| Review | une session, sans les reviewers des plugins | une session, plus les reviewers des plugins | deux sessions indépendantes, plus les reviewers des plugins |
| Captures, Chrome, rétro, vérification des précédents douteux | non | oui | oui |
| Plafonds test/fix · review · CI · durée | 3 · 2 · 2 · 1 h 30 | 5 · 3 · 3 · 3 h | 8 · 5 · 4 · 5 h |

- **Choisir le niveau** : `/saver effort high` en commentaire (avant la prise en charge, ou sur un ticket arrêté ou bloqué), `sprintsaver run <projet>#<iid> --effort high`, `effort: low` sur un projet de la config, ou `effort.default` pour tous. Le niveau du ticket l'emporte sur celui du projet, qui l'emporte sur `effort.default`.
- **Voir ce que fait chaque niveau** : `sprintsaver config effort` affiche le tableau complet, phase par phase, avec tes surcharges.
- **Régler un niveau** : `effort.levels.<niveau>` dans `config.yaml` surcharge clé par clé (`phases.<phase>.model`, `phases.<phase>.effort`, `steps`, `limits`). `screenshots.enabled`, `chrome.enabled` et `retro.enabled` coupent leur étape à tous les niveaux.
- Un ticket bloqué par un plafond propose dans son commentaire de reprendre au niveau au-dessus : `/saver effort high` puis `/saver retry`.

### Piloter depuis la forge : commandes `/saver`

Écris une commande au début d'une ligne, en commentaire du ticket ou de la MR (`watch` doit tourner ; ✅ ou ❌ confirme la lecture, 30 s au plus). Seuls toi et les comptes de `commands.allowedUsers` (config) sont écoutés.

| Commande | Effet |
|---|---|
| `/saver status` · `/saver help` | état du ticket · liste des commandes |
| `/saver retry [consigne]` | reprend un ticket bloqué ; la consigne est transmise aux sessions |
| `/saver retry analyse\|tests\|code\|review\|ci [consigne]` | repart de cette phase, sur la branche existante |
| `/saver skip ci` · `/saver skip review` | livre sans CI verte · saute la review bloquée (signalé dans la MR) |
| `/saver plan` puis `/saver go [consigne]` | publie le plan après l'analyse et attend ton `go` (`plan` s'écrit avant la prise en charge) |
| `/saver stop` · `/saver abort` | pause après la phase en cours · tout de suite ; `go` reprend |
| `/saver fix [consigne]` | sur une MR livrée : corrige les fils non résolus et la consigne, répond dans chaque fil et résout ceux corrigés |
| `/saver next` | passe ce ticket en tête de la file |
| `/saver effort low\|medium\|high` | niveau d'effort du ticket (voir plus haut) |
| `/saver opus` · `/saver budget 4h` · `/saver no-chrome` | options du ticket : Opus pour toutes les phases, durée maximale, sessions sans Chrome |
| `/saver restart confirm` | repart de zéro (branche distante et état supprimés) |

## Données locales (`~/.sprintsaver/`)

| Chemin | Contenu |
|---|---|
| `config.yaml` | Configuration |
| `state/<projet>-<iid>.json` | État d'un ticket. Le supprimer, avec la branche, force un redémarrage complet (ou `/saver restart confirm`). |
| `commands.json` | Commentaires déjà lus par ticket et options demandées avant la prise en charge |
| `repos/<projet>` | Clones de référence |
| `worktrees/<projet>-<iid>` | Worktrees en cours ou bloqués (`<projet>-<iid>.avant` : version de base, le temps des captures d'écran) |
| `runs/<projet>-<iid>/` | Transcripts des sessions (purgés après 30 jours), `summaries.jsonl`, `retro.md`, `retro.patch` |
| `sprintsaver.log` | Journal |
| `skills/` | Tes skills : compléments ou remplacements de ceux de SprintSaver, skills projet |
| `plugins/<id>/` | Plugins installés |

## Personnaliser

Tout se règle dans `~/.sprintsaver/`, sans toucher au code de SprintSaver (ADR, amendement 9). Le plus simple : `sprintsaver skill --install`, puis demande à Claude Code ce que tu veux (« ajoute un lint avant la review », « coupe les captures sur ce projet »). Ce skill lui apprend tout ce qui suit.

| Je veux… | Comment |
|---|---|
| changer un réglage (option, délai, label) | `config.yaml` ; toutes les clés commentées : `sprintsaver config default` ; vérifier : `sprintsaver config check` |
| changer un modèle, un effort, une étape ou un plafond | `effort.levels.<niveau>` dans `config.yaml` ; valeurs effectives : `sprintsaver config effort` |
| apprendre un fait durable sur un projet | `~/.sprintsaver/skills/projects/<projet>.md` (gabarit : `skills/projects/_template.md`) |
| compléter la méthode d'une phase | un fichier au même chemin dans `~/.sprintsaver/skills/` (ex. `phases/review/SKILL.md`) s'ajoute au skill de SprintSaver |
| la réécrire | `sprintsaver skills eject phases/review`, puis modifie la copie |
| faire passer une commande avant la review | un plugin avec des `checks` |
| ajouter un angle de review (sécurité…) | un plugin avec des `reviewers` |
| réagir à un ticket pris, bloqué, livré | un plugin avec des `events` |

**Plugins.** Un plugin est un dossier `~/.sprintsaver/plugins/<id>/` avec un manifeste `sprintsaver-plugin.yaml` :

```yaml
id: acme.qualite
projects: [boutique]          # facultatif : tous les projets sinon
checks:                       # après la commande de test ; un échec part en correction
  - name: lint
    run: npm run lint
reviewers:                    # une session de review de plus, guidée par ce skill
  - name: sécurité
    skill: reviewers/securite.md
events:                       # l'événement arrive en JSON sur l'entrée standard ; ne bloque jamais
  - on: ticket.delivered      # ticket.picked, ticket.blocked, ticket.delivered, mr.reworked
    run: ./notifier.sh
```

`sprintsaver plugin new <id>` crée ce squelette commenté, `plugin link <dossier>` lie un plugin en cours d'écriture, `plugin install <url git>` installe après avoir montré chaque commande, `plugin list` et `plugin remove <id>`. Un plugin peut aussi apporter des skills dans son dossier `skills/`. Les plugins tournent avec tes droits, sans sandbox : n'installe que ceux dont tu as lu les commandes.

**Rétro.** Après chaque ticket, la rétro (désactivable avec `retro.enabled: false`) peut proposer un patch sur tes skills dans `~/.sprintsaver/runs/<projet>-<iid>/retro.patch`. Relis-le, puis :

```bash
sprintsaver skills apply ~/.sprintsaver/runs/<projet>-<iid>/retro.patch
```

`sprintsaver skills list` montre ce que tu as personnalisé ; `doctor` signale une copie dont l'original a changé depuis. Les captures avant/après se coupent avec `screenshots.enabled: false` ; elles demandent un navigateur headless sur le poste (Playwright dans les dépendances du dépôt, ou Google Chrome).

## Limites connues (v1)

- Aucune restriction sur qui peut poser `auto::ready` (les commandes `/saver`, elles, sont réservées), et les sessions tournent en `bypassPermissions` sans sandbox (un garde-fou bloque seulement les push et les écritures hors du worktree).
- Les commentaires de review sur la MR ne sont repris que sur commande (`/saver fix`).
- Un seul ticket est traité à la fois, et seulement quand ton poste est allumé avec `watch` lancé.
