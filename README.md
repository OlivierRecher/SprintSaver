<p align="center"><img src="ui/icon.svg" width="72" height="72" alt=""></p>

<h1 align="center">SprintSaver</h1>

<p align="center">
Pose <code>auto::ready</code> sur un ticket GitLab. SprintSaver écrit les tests qui prouvent ses critères d'acceptation, puis le code. Il passe la code review et la CI, et t'assigne une merge request prête à relire.
</p>

<p align="center"><img src="docs/images/suivi.png" alt="Interface de suivi : le ticket en cours et son étape, les tickets qui demandent une action, le backlog et les MR livrées" width="900"></p>

- **Les tests d'abord.** Chaque critère d'acceptation testable devient un test, écrit avant le code. Les critères sont les cases à cocher du ticket, dans la description comme dans les commentaires. Une case n'est cochée que si un test la prouve et qu'une vérification indépendante le confirme.
- **Des boucles qui s'arrêtent seules.** Tests, review et CI bouclent jusqu'au vert, dans des plafonds fixés. Au-delà, le ticket passe « bloqué » avec un commentaire qui dit pourquoi.
- **Une session Claude par étape.** Le travail d'ingénierie est confié à des sessions du Claude Agent SDK, guidées par les skills de `skills/`. Tout le reste (statuts, boucles, git, GitLab) est du code déterministe : seul l'orchestrateur écrit sur GitLab et pousse.
- **Pilotable depuis GitLab ou le navigateur.** Une commande `/saver` en commentaire relance, met en pause ou priorise un ticket, et `sprintsaver ui` suit l'avancement en direct.
- **Personnalisable sans toucher au code.** Les réglages, skills et plugins vivent dans `~/.sprintsaver/`.

Pour découvrir le code, commence par [docs/architecture.md](docs/architecture.md). Les décisions et leurs raisons sont dans l'[ADR](docs/adr/0001-architecture-sprintsaver-v1.md).

## Sommaire

- [Démarrage rapide](#démarrage-rapide)
- [Exemple : un ticket, du label à la MR](#exemple--un-ticket-du-label-à-la-mr)
- [Suivre l'avancement : `sprintsaver ui`](#suivre-lavancement--sprintsaver-ui)
- [Piloter depuis GitLab : commandes `/saver`](#piloter-depuis-gitlab--commandes-saver)
- [Personnaliser](#personnaliser)
- [Installation en détail](#installation-en-détail)
- [Référence](#référence)
- [Développement](#développement)

## Démarrage rapide

Il te faut Node.js ≥ 22, git ≥ 2.30, [Claude Code](https://claude.com/claude-code) connecté à ton compte (`claude` dans le PATH, sans `ANTHROPIC_API_KEY`) et la CLI GitLab [glab](https://gitlab.com/gitlab-org/cli).

```bash
glab auth login --hostname gitlab.com   # SprintSaver utilise cette connexion, il ne stocke aucun jeton
npm install && npm run build && npm link
sprintsaver init                        # projets suivis, commandes vérifiées par une exécution réelle, statuts
sprintsaver doctor --smoke              # vérifie git, glab, Claude Code et lance une mini-session
sprintsaver watch                       # traite les tickets auto::ready, un à la fois
sprintsaver ui                          # dans un autre terminal : l'interface de suivi
```

## Exemple : un ticket, du label à la MR

Un ticket de la boutique, avec ses critères d'acceptation en cases à cocher (une case ajoutée plus tard en commentaire compte aussi ; un ticket sans case est analysé à partir de son texte) :

```markdown
Les clients perdent leur panier quand ils se reconnectent.

## Critères d'acceptation
- [ ] Le panier d'un visiteur est rattaché à son compte à la connexion
- [ ] Les articles du panier sont toujours là après déconnexion puis reconnexion
- [ ] Deux lignes du même article fusionnent et leurs quantités s'additionnent
- [ ] Le parcours est agréable sur mobile (vérification manuelle)
```

Tu poses `auto::ready`. Au passage suivant, `watch` le prend en charge :

1. **Analyse.** Le label est retiré et le ticket passe « en cours ». La session d'analyse classe chaque critère : les trois premiers sont testables, le dernier relève d'une validation humaine (son auteur l'a marqué ainsi). Elle commente son plan sur le ticket.
2. **Tests.** Trois tests sont écrits, un par critère testable. Ils échouent : c'est voulu.
3. **Développement.** Le code est écrit, puis la boucle tests / correctifs tourne jusqu'au vert (5 itérations au plus).
4. **Code review.** Une session relit le diff. Ses findings bloquants partent en correction (3 tours au plus) ; une autre session vérifie que chaque test prouve bien son critère.
5. **CI.** La branche `sprintsaver/142-panier-…` est poussée, une MR Draft s'ouvre et la boucle CI tourne jusqu'au pipeline vert.
6. **Livraison.** Le rebase est fait et la MR rédigée, avec captures avant/après si l'interface change. La MR passe Ready et t'est assignée ; les trois critères prouvés sont cochés et le ticket passe « livré en review ».

Pendant tout ce temps, un commentaire de statut est tenu à jour sur le ticket :

> **SprintSaver** · ⏳ en cours
>
> ✅ Analyse · ✅ Tests · ⏳ Code · ▫️ Review · ▫️ CI · ▫️ Livraison
>
> 38 min · test/fix 2/5 · review 0/3 · CI 0/3

Si un plafond est atteint ou qu'une question bloque, le ticket passe « bloqué » avec un commentaire qui explique pourquoi. Le worktree est gardé, et une réponse suffit à le relancer :

```text
/saver retry review
Le montant doit être arrondi ligne par ligne, pas sur le total.
```

## Suivre l'avancement : `sprintsaver ui`

```bash
sprintsaver ui              # http://127.0.0.1:7420, ouvre le navigateur
sprintsaver ui --port 8080 --no-open
```

La page se met à jour toute seule, toutes les 3 secondes. Elle tourne à côté de `watch`, et reste utile quand il est arrêté (historique, blocages).

- **En cours** : l'étape atteinte (Analyse, Tests, Développement, Code review, CI, Livraison) et le temps passé dans chacune ; les boucles et leurs plafonds ; ce que fait la session Claude en ce moment (derniers appels d'outils, lus dans son transcript : `transcripts.enabled`) ; le temps actif et le coût des sessions.
- **Action requise** : ce qui t'attend. Un ticket bloqué (avec la raison et l'étape), un plan à valider, un ticket en pause.
- **Backlog** : les tickets `auto::ready` dans l'ordre où `watch` les prendra, y compris ceux passés en tête.
- **Livrés** : les MR prêtes à relire, avec leur durée, leur coût et les critères prouvés. Chaque ticket a sa page : l'historique des sessions, les critères avec leur preuve, les tests écrits, le plan et la rétro.

<p align="center">
<img src="docs/images/suivi-action.png" alt="Confirmation d'une action : relancer un ticket depuis une étape, avec une consigne facultative" width="49%">
<img src="docs/images/suivi-ticket.png" alt="Page d'un ticket : sessions, critères d'acceptation et tests écrits" width="49%">
</p>

**Les boutons postent des commandes GitLab.** « Relancer », « Valider le plan », « Prioriser »… postent la commande `/saver` correspondante en commentaire du ticket, avec ton compte glab. `watch` la lit comme si tu l'avais tapée (≈ 30 s) et la page montre quand c'est fait. L'interface n'écrit rien d'autre, et ne propose que les commandes que le moteur accepte dans l'état du ticket.

<p align="center">
<img src="docs/images/suivi-sombre.png" alt="Thème sombre" width="66%">
<img src="docs/images/suivi-mobile.png" alt="Affichage sur téléphone" width="22%">
</p>

La page suit le thème du système, avec une bascule clair/sombre. Elle n'est servie que sur `127.0.0.1`, et un envoi exige le jeton de la page. Pour l'essayer sans GitLab, sur des données de démonstration : `npm run ui:demo`.

## Piloter depuis GitLab : commandes `/saver`

Écris une commande au début d'une ligne, en commentaire du ticket ou de sa MR. `watch` doit tourner ; une réaction ✅ ou ❌ confirme la lecture, 30 s au plus après. Seuls toi et les comptes de `commands.allowedUsers` sont écoutés.

| Commande | Effet |
|---|---|
| `/saver status` · `/saver help` | état du ticket · liste des commandes |
| `/saver retry [consigne]` | reprend un ticket bloqué ; la consigne est transmise aux sessions |
| `/saver retry analyse\|tests\|code\|review\|ci [consigne]` | repart de cette étape, sur la branche existante |
| `/saver skip ci` · `/saver skip review` | livre sans pipeline vert · saute la review bloquée (signalé dans la MR) |
| `/saver plan` puis `/saver go [consigne]` | publie le plan après l'analyse et attend ton `go` (`plan` s'écrit avant la prise en charge) |
| `/saver stop` · `/saver abort` | pause après l'étape en cours · tout de suite ; `go` reprend |
| `/saver fix [consigne]` | sur une MR livrée : corrige les fils non résolus et la consigne, répond dans chaque fil et résout ceux corrigés |
| `/saver next` | passe ce ticket en tête du backlog |
| `/saver opus` · `/saver budget 4h` · `/saver no-chrome` | options du ticket |
| `/saver restart confirm` | repart de zéro (branche distante et état supprimés) |

## Personnaliser

Tout se règle dans `~/.sprintsaver/`, sans toucher au code de SprintSaver (ADR, amendement 9). Le plus simple : `sprintsaver skill --install`, puis demande à Claude Code ce que tu veux (« ajoute un lint avant la review », « coupe les captures sur ce projet »). Ce skill lui apprend tout ce qui suit.

| Je veux… | Comment |
|---|---|
| changer un plafond, un modèle, une option | `~/.sprintsaver/config.yaml` ; toutes les clés commentées : `sprintsaver config default` ; vérifier : `sprintsaver config check` |
| apprendre un fait durable sur un projet | `~/.sprintsaver/skills/projects/<projet>.md` |
| compléter la méthode d'une étape | un fichier au même chemin dans `~/.sprintsaver/skills/` (ex. `phases/review/SKILL.md`) |
| la réécrire | `sprintsaver skills eject phases/review`, puis modifie la copie |
| faire passer une commande avant la review | un plugin avec des `checks` |
| ajouter un angle de review (sécurité, accessibilité…) | un plugin avec des `reviewers` |
| réagir à un ticket pris, bloqué, livré | un plugin avec des `events` |

### Réglages : `config.yaml`

```yaml
limits:
  testFix: 8            # plus d'itérations tests / correctifs avant de bloquer
  maxDurationMin: 240   # temps actif maximal d'un ticket
models:
  review: claude-opus-5-5
  mr-writeup: claude-sonnet-5-5
screenshots:
  enabled: false        # pas de captures avant/après dans les MR
commands:
  allowedUsers: [camille, lea]   # collègues autorisés à envoyer des commandes /saver
```

### Ce que les sessions doivent savoir d'un projet

`~/.sprintsaver/skills/projects/boutique.md` est injecté dans toutes les sessions des tickets du projet `boutique`. On y met des faits durables et vérifiables, jamais le récit d'un ticket. Le gabarit est dans [`skills/projects/_template.md`](skills/projects/_template.md).

```markdown
## Contexte
Boutique en ligne (Next.js 15, Prisma, PostgreSQL). Le panier vit dans `src/cart/`.

## Commandes
- Tests ciblés : `npm test -- <dossier>` ; les tests d'intégration exigent `docker compose up -d db`.
- `npm run lint` n'est lancé que par la CI : lance-le avant de rendre la main.

## Captures d'écran
`npm run dev` sur http://localhost:3000, compte de démo `demo@boutique.test` / `demo`.

## Conventions de code et de test
- Un test par comportement, nommé en français : `it("fusionne deux lignes du même article")`.
- Les montants sont des entiers en centimes, jamais des flottants.

## Pièges connus
- `tests/e2e/checkout.spec.ts` est instable en local : ne pas s'y fier pour conclure.
```

### Compléter une étape

Un fichier au même chemin que le skill de SprintSaver s'ajoute à lui. Par exemple, `~/.sprintsaver/skills/phases/review/SKILL.md` :

```markdown
## Règles de l'équipe
- Toute requête SQL construite à la main est un finding bloquant : on passe par Prisma.
- Une migration sans retour arrière documenté est un finding bloquant.
```

Pour réécrire une étape entièrement, `sprintsaver skills eject phases/review` en fait une copie (`mode: replace`) à modifier. `sprintsaver doctor` signale une copie dont l'original a changé depuis.

### Plugins

Un plugin est un dossier `~/.sprintsaver/plugins/<id>/` avec un manifeste `sprintsaver-plugin.yaml` :

```yaml
id: acme.qualite
description: Lint, typecheck et revue sécurité
projects: [boutique]            # facultatif : tous les projets sinon
checks:                         # après la commande de test ; un échec part en correction
  - name: lint
    run: npm run lint
  - name: typecheck
    run: npx tsc --noEmit
reviewers:                      # une session de review de plus, guidée par ce skill
  - name: sécurité
    skill: reviewers/securite.md
events:                         # l'événement arrive en JSON sur l'entrée standard ; ne bloque jamais
  - on: ticket.delivered        # ticket.picked, ticket.blocked, ticket.delivered, mr.reworked
    run: ./notifier.sh
```

Le `notifier.sh` du plugin reçoit l'événement (`event`, `project`, `iid`, `title`, `issueUrl`, `branch`, `mrUrl`, `reason`), par exemple pour prévenir l'équipe :

```bash
#!/bin/sh
jq -r '"MR prête à relire : \(.title) \(.mrUrl)"' | curl -s -X POST -H 'Content-Type: text/plain' --data-binary @- "$WEBHOOK_URL"
```

`sprintsaver plugin new <id>` crée ce squelette commenté, `plugin link <dossier>` lie un plugin en cours d'écriture, `plugin install <url git>` installe après avoir montré chaque commande, `plugin list` et `plugin remove <id>`. Un plugin peut aussi apporter des skills dans son dossier `skills/`. Les plugins tournent avec tes droits, sans sandbox : n'installe que ceux dont tu as lu les commandes.

### Rétro

Après chaque ticket, la rétro (désactivable avec `retro.enabled: false`) peut proposer un patch sur tes skills, dans `~/.sprintsaver/runs/<projet>-<iid>/retro.patch`. Relis-le, puis applique-le :

```bash
sprintsaver skills apply ~/.sprintsaver/runs/boutique-142/retro.patch
```

## Installation en détail

### Connexion GitLab : glab

SprintSaver ne stocke aucun jeton : il relit celui de glab à chaque démarrage et ne le garde qu'en mémoire. C'est glab qui crée la connexion, la range (par défaut dans le trousseau du système) et la renouvelle. Le jeton sert pour l'API comme pour les push git. Sur un 401, SprintSaver le relit une fois, ce qui couvre une connexion web expirée.

| | Personal Access Token ou connexion web (défaut) | Project Access Token |
|---|---|---|
| **Où le créer** | Préférences → Access tokens, ou `glab auth login --web` | Projet → Settings → Access tokens |
| **Réglages** | scope `api` | scope `api`, rôle **Developer** au minimum |
| **Périmètre** | tous tes projets suivis | un seul projet (glab garde une connexion par hôte) |
| **Auteur des MR et des pushs** | toi | le bot du projet |
| **Assignee des MR** | toi | toi : `init` te demande ton username |

Dans les deux cas, les commits portent ton identité git. Avec un jeton de projet, la MR est ouverte par le bot : tu peux l'approuver toi-même. Ses commentaires sont signés du bot ; pour que l'interface de suivi puisse poster des commandes, ajoute ce compte à `commands.allowedUsers`. `sprintsaver doctor` vérifie la connexion et l'accès à chaque projet.

### `sprintsaver init`

Pour chaque projet, un **agent de configuration** propose toute la config en quelques minutes (ADR, amendement 5) :

- **les commandes de setup, build et test qui marchent sur ta machine.** Un sous-agent relève les versions de toolchain exigées par le dépôt (CI, Dockerfile, `.nvmrc`, manifestes…) et écrit des commandes qui fixent la version, de préférence avec un gestionnaire déjà installé (mise, fnm, volta, nvm, pyenv, uv…). SprintSaver **exécute réellement** ces commandes dans un worktree jetable, trois tentatives au plus, et distingue une commande cassée de tests déjà rouges sur la branche par défaut ;
- **le checkout local** d'où copier `.env` et les dépendances, le mode de test, le pipeline surveillé, et les fichiers ignorés à copier. L'agent n'en voit que les noms, jamais le contenu ;
- **les trois statuts** (en cours, livré en review, bloqué), sur un statut natif ou un label, et les labels `bug` et `feature`.

Rien n'est écrit sur GitLab ni dans la config avant ta validation. Sans question : `sprintsaver init --yes --project groupe/projet` ; pour voir sans rien écrire : `--dry-run`. Relance `init` quand ton environnement change. La config est dans `~/.sprintsaver/config.yaml`, modifiable à la main.

**Fichiers non versionnés.** Chaque ticket est traité dans un worktree neuf, sans `.env` ni config locale. SprintSaver y copie les fichiers listés par le `.worktreeinclude` du dépôt (convention Claude Code), sinon par `worktreeInclude`. Il les prend dans ton checkout (`localCheckout`) ou dans le clone interne, et clone les `cowDirs` (ex. `node_modules`) en copy-on-write.

## Référence

### Commandes

| Commande | Effet |
|---|---|
| `sprintsaver watch` | Boucle continue : lit GitLab toutes les 2 min et traite un ticket à la fois. Un premier Ctrl+C arrête après l'étape en cours, un second tout de suite. |
| `sprintsaver run <projet>#<iid> [--accept-ci]` | Traite ce ticket tout de suite, label ou non. `--accept-ci` livre un ticket bloqué en CI sans pipeline vert. |
| `sprintsaver ui [--port <port>] [--no-open]` | Interface de suivi dans le navigateur. |
| `sprintsaver status` | Le même état, dans le terminal. |
| `sprintsaver doctor [--smoke]` | Vérifie la config, git, glab, Claude Code et les plugins ; `--smoke` lance une mini-session. |
| `sprintsaver init` | Configure les projets suivis. |
| `sprintsaver config \| plugin \| skills \| skill` | Personnaliser (voir plus haut). |

### Données locales (`~/.sprintsaver/`)

| Chemin | Contenu |
|---|---|
| `config.yaml` | Configuration |
| `state/<projet>-<iid>.json` | État d'un ticket. Le supprimer, avec la branche, force un redémarrage complet (ou `/saver restart confirm`). |
| `commands.json` | Commentaires déjà lus par ticket, options demandées avant la prise en charge |
| `sprintsaver.lock` | Processus qui traite des tickets (`watch` ou `run`) ; l'interface le lit pour savoir si `watch` tourne |
| `repos/<projet>` | Clones de référence |
| `worktrees/<projet>-<iid>` | Worktrees en cours ou bloqués |
| `runs/<projet>-<iid>/` | Transcripts des sessions (purgés après 30 jours), `summaries.jsonl`, `retro.md`, `retro.patch` |
| `sprintsaver.log` | Journal |
| `skills/`, `plugins/<id>/` | Tes skills et tes plugins |

### Variables d'environnement

| Variable | Effet |
|---|---|
| `SPRINTSAVER_HOME` | Racine des données (défaut `~/.sprintsaver`) |
| `SPRINTSAVER_LOG_LEVEL` | Niveau du journal (`info` par défaut, `debug`…) |
| `SPRINTSAVER_CLAUDE_PATH` | Exécutable Claude Code à utiliser |
| `SPRINTSAVER_SKILLS_DIR` | Dossier des skills de l'outil (mise au point) |
| `SPRINTSAVER_CHECKOUT_ROOTS` | Dossiers où `init` cherche ton checkout local, séparés par `:` |

### Limites connues

- Personne n'est empêché de poser `auto::ready` (les commandes `/saver`, elles, sont réservées). Les sessions tournent en `bypassPermissions` sans sandbox : un garde-fou bloque seulement les push et les écritures hors du worktree.
- Les commentaires de review sur la MR ne sont repris que sur commande (`/saver fix`).
- Un seul ticket est traité à la fois, et seulement quand ton poste est allumé avec `watch` lancé.

## Développement

```bash
npm run dev -- status     # le CLI depuis les sources
npm run check             # typecheck, Biome (lint et format), tests ; avant chaque commit
npm run build             # tsc vers dist/
npm run ui:demo           # l'interface de suivi sur des données de démonstration
npm run e2e:local         # vraies sessions Claude sur un GitLab simulé (consomme du quota)
```

| Dossier | Contenu |
|---|---|
| `src/engine/` | Moteur d'un ticket : une étape par fichier dans `steps/`, commandes `/saver`, boucle `watch` |
| `src/agent/`, `src/phases/` | Sessions Claude, skills, garde-fou ; prompts et sorties structurées |
| `src/gitlab/`, `src/git/`, `src/state/` | Client GitLab, worktrees et rebase, état local |
| `src/ui/`, `ui/` | Interface de suivi : données, actions, rendu HTML, serveur ; feuille de style, script et police servis tels quels |
| `src/plugins/`, `agent-skill/` | Plugins et skill de personnalisation pour Claude Code |
| `skills/` | Skills injectés dans les sessions |

Le code est décrit dans [docs/architecture.md](docs/architecture.md), les décisions dans l'[ADR](docs/adr/0001-architecture-sprintsaver-v1.md). Le contexte produit et le système visuel de l'interface sont dans [PRODUCT.md](PRODUCT.md) et [DESIGN.md](DESIGN.md).

La police Figtree de l'interface est sous licence [SIL Open Font License](ui/fonts/OFL.txt).
