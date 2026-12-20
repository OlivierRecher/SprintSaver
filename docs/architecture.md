# Architecture

À lire en premier si tu découvres le code. Les décisions et leurs raisons sont dans l'[ADR](adr/0001-architecture-sprintsaver-v1.md).

## En une phrase

Du code **déterministe** (statuts, boucles, plafonds, git, forge GitLab ou GitHub) pilote des **sessions Claude**, une par phase, guidées par des skills. Seul ce code écrit sur la forge et pousse : les sessions modifient le worktree, rien de plus.

## Les couches

```mermaid
flowchart TD
  CLI["cli/ : init, watch, run, status, doctor"] --> APP["app.ts : assemble les implémentations"]
  APP --> ENGINE["engine/ : moteur d'un ticket"]
  ENGINE -->|interfaces de contracts.ts| PORTS
  subgraph PORTS["Implémentations"]
    GITLAB["gitlab/ et github/ : API REST et GraphQL de la forge"]
    GIT["git/ : clones, worktrees, rebase"]
    AGENT["agent/ : sessions Claude, skills, garde-fou"]
    STATE["state/ : état JSON, runs, verrou"]
  end
  ENGINE --> DOMAIN["domain/ : textes et parseurs purs"]
  ENGINE --> PHASES["phases/ : prompts et sorties structurées"]
```

- **`contracts.ts`** est la frontière : le moteur ne connaît que ces interfaces. Les tests branchent des doubles en mémoire (`tests/helpers/fakes.ts`) ; `app.ts` branche les vraies implémentations.
- **La forge** (ADR amendement 12) : le port `GitLabApi` de `contracts.ts` a deux implémentations, `gitlab/api.ts` et `github/api.ts` (CI GitHub Actions dans `github/actions.ts`). `forge/` porte ce qui leur est commun : client HTTP (`http.ts` : retry, jeton relu sur un 401), lecture du jeton par la CLI (`auth.ts`), choix de la forge (`connect.ts` : glab ou gh, client, utilisateur Basic de git) et découverte pour `init` et `doctor` (`discovery.ts`). Le nom `GitLabApi` et le champ `deps.gitlab` désignent la forge, quelle qu'elle soit.
- **`domain/`** ne fait aucune entrée-sortie : rendu des commentaires et de la MR, cases à cocher, commandes `/saver`. C'est là que vivent les textes visibles (en français).

## Le moteur d'un ticket

```
processor.ts   choisit comment reprendre (nouveau, bloqué, retry, skip, fix)
start.ts       pose l'état de cette reprise
run.ts         TicketRun : état, temps actif, sessions, table STEPS
steps/         une étape par fichier
```

`TicketRun.execute` parcourt `TICKET_PHASES` et appelle, pour chaque phase pas encore atteinte, l'étape de la table `STEPS`. L'état est sauvegardé après chaque étape : un crash ou un Ctrl+C reprend là où le ticket en était.

| Phase atteinte | Étape | Ce qu'elle fait |
|---|---|---|
| `prepared` | `steps/prepare.ts` | clone, worktree, images du ticket |
| `analysed` | `steps/analyse.ts` | critères testables, plan, questions bloquantes, précédents (`precedents.ts`) |
| `tests_written` | `steps/write-tests.ts` | tests des critères (red) |
| `implemented` | `steps/implement.ts` | le code |
| `tests_green` | `steps/tests.ts` | boucle tests / correction |
| `reviewed` | `steps/review.ts` | boucle review / correction, preuves des critères |
| `pushed` | `steps/push.ts` | push, MR Draft |
| `ci_green` | `steps/ci.ts` | boucle CI / correction |
| `finalized` | `steps/deliver.ts` | rebase (`rebase.ts`), rédaction, captures (`showcase.ts`), MR Ready |

**Plugins** (`src/plugins/`, ADR amendement 9) : le moteur ne les connaît que par le contrat `Extensions`. `steps/tests.ts` lance leurs `checks` après la commande de test, `steps/review.ts` leurs `reviewers` après la review générale, et `run.emit` transmet les événements (prise en charge, blocage, livraison, retouche). Leurs skills passent par les couches de `agent/skills.ts` : outil, plugins, puis `~/.sprintsaver/skills`.

Hors de la table : `block.ts` (blocage, appelé sur toute erreur), `retro.ts` (fin de ticket), `rework.ts` (`/saver fix` sur une MR livrée).

**Niveaux d'effort** (`src/config/effort.ts`, ADR amendement 13) : `run.effort` donne le profil du ticket (`low`, `medium`, `high`, surchargé par `effort.levels` de la config) : modèle et effort de chaque session, étapes facultatives (`reviewSessions`, reviewers des plugins, captures, Chrome, rétro, vérification des précédents) et plafonds, que `run.limits` rend avec les délais de la config. Une étape lit `run.effort.steps` plutôt que la config ; `run.runAgent` passe au runner les réglages résolus de la session.

**Précédents** (`src/engine/precedents.ts`, ADR amendement 14) : après l'analyse, un précédent `explicit` devient `same-fix`, un `doubt` passe par la session `precedent-check` (étape `precedentCheck` du niveau), sinon reste `context`. Le diff des précédents `same-fix` (MR par la forge, commits par git) devient `analysis.reuse`, que `prompts.ts` met dans le contexte des phases de code et de la review (`reuseBlock`). `steps/implement.ts` note `reuseStart` ; au plafond test/fix qui suit, `steps/tests.ts` appelle `abandonReuse` (commit de retour au point de départ, `reuseAbandoned`) et relance l'implémentation au lieu de bloquer.

**Règle d'une étape** : elle lit et modifie `run.state`, lance ses sessions par `run.runAgent` (qui enregistre le résumé de phase), commite par `run.commit` et lève `TicketBlocked` pour bloquer le ticket. Les boucles s'appellent entre elles (la CI relance tests et review), jamais l'inverse.

## Où modifier quoi

| Je veux… | Fichier |
|---|---|
| changer la méthode d'une session | `skills/phases/<phase>/SKILL.md` |
| changer ce qu'une session reçoit | `src/phases/prompts.ts` |
| changer ce qu'une session rend | `src/phases/schemas.ts` |
| changer un texte posté sur la forge | `src/domain/comments.ts`, `mr-description.ts`, `status-note.ts` (« MR » ou « PR » : `forge-terms.ts`) |
| changer un appel à la forge | `src/gitlab/api.ts` ou `src/github/api.ts` (même port, `contracts.ts`) |
| changer l'enchaînement ou une boucle | `src/engine/steps/` |
| ajouter un réglage | `src/config/schema.ts` (valeur par défaut obligatoire) |
| changer un modèle, un effort, une étape facultative ou un plafond par défaut | `src/config/effort.ts` (`BUILTIN_EFFORT_LEVELS`, ADR amendement 13) |
| ajouter une commande `/saver` | `src/domain/commands.ts` (parseur) puis `src/engine/commands.ts` |
| ajouter un point d'extension aux plugins | `src/plugins/manifest.ts`, contrat `Extensions` de `src/contracts.ts`, puis l'étape concernée ; documenter dans `agent-skill/sprintsaver/SKILL.md` |

## Qualité

- `npm run check` avant chaque commit : typecheck strict, Biome (lint et format), tests.
- Chaque changement de comportement s'accompagne d'un test dans `tests/`, même arborescence que `src/`.
- Après une modification des prompts, des skills ou du moteur : `npm run e2e:local` (vraies sessions Claude sur un GitLab simulé).
