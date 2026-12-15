# Architecture

À lire en premier si tu découvres le code. Les décisions et leurs raisons sont dans l'[ADR](adr/0001-architecture-sprintsaver-v1.md).

## En une phrase

Du code **déterministe** (statuts, boucles, plafonds, git, GitLab) pilote des **sessions Claude**, une par phase, guidées par des skills. Seul ce code écrit sur GitLab et pousse : les sessions modifient le worktree, rien de plus.

## Les couches

```mermaid
flowchart TD
  CLI["cli/ : init, watch, run, status, ui, doctor"] --> APP["app.ts : assemble les implémentations"]
  CLI --> UI["ui/ : interface de suivi, lecture seule + commentaires /saver"]
  UI -->|interfaces de contracts.ts| PORTS
  APP --> ENGINE["engine/ : moteur d'un ticket"]
  ENGINE -->|interfaces de contracts.ts| PORTS
  subgraph PORTS["Implémentations"]
    GITLAB["gitlab/ : API REST et GraphQL"]
    GIT["git/ : clones, worktrees, rebase"]
    AGENT["agent/ : sessions Claude, skills, garde-fou"]
    STATE["state/ : état JSON, runs, verrou"]
  end
  ENGINE --> DOMAIN["domain/ : textes et parseurs purs"]
  ENGINE --> PHASES["phases/ : prompts et sorties structurées"]
```

- **`contracts.ts`** est la frontière : le moteur ne connaît que ces interfaces. Les tests branchent des doubles en mémoire (`tests/helpers/fakes.ts`) ; `app.ts` branche les vraies implémentations.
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
| `analysed` | `steps/analyse.ts` | critères testables, plan, questions bloquantes |
| `tests_written` | `steps/write-tests.ts` | tests des critères (red) |
| `implemented` | `steps/implement.ts` | le code |
| `tests_green` | `steps/tests.ts` | boucle tests / correction |
| `reviewed` | `steps/review.ts` | boucle review / correction, preuves des critères |
| `pushed` | `steps/push.ts` | push, MR Draft |
| `ci_green` | `steps/ci.ts` | boucle CI / correction |
| `finalized` | `steps/deliver.ts` | rebase (`rebase.ts`), rédaction, captures (`showcase.ts`), MR Ready |

**Plugins** (`src/plugins/`, ADR amendement 9) : le moteur ne les connaît que par le contrat `Extensions`. `steps/tests.ts` lance leurs `checks` après la commande de test, `steps/review.ts` leurs `reviewers` après la review générale, et `run.emit` transmet les événements (prise en charge, blocage, livraison, retouche). Leurs skills passent par les couches de `agent/skills.ts` : outil, plugins, puis `~/.sprintsaver/skills`.

Hors de la table : `block.ts` (blocage, appelé sur toute erreur), `retro.ts` (fin de ticket), `rework.ts` (`/saver fix` sur une MR livrée).

**Règle d'une étape** : elle lit et modifie `run.state`, lance ses sessions par `run.runAgent` (qui enregistre le résumé de phase), commite par `run.commit` et lève `TicketBlocked` pour bloquer le ticket. Les boucles s'appellent entre elles (la CI relance tests et review), jamais l'inverse.

## L'interface de suivi

`sprintsaver ui` (ADR amendement 11) est un processus à part, sans verrou. `ui/snapshot.ts` assemble ce que la page affiche à partir des mêmes contrats que le moteur (`StateStore`, `RunRecorder`, `CommandStore`) et de la file GitLab ; `ui/render.ts` en fait du HTML, rafraîchi toutes les 3 s par `ui/app.js`. Une action ne touche jamais l'état : `ui/actions.ts` choisit les commandes valides et le serveur poste le commentaire `/saver` sur le ticket, que `watch` lit comme les autres. `npm run ui:demo` la lance sur des données synthétiques.

## Où modifier quoi

| Je veux… | Fichier |
|---|---|
| changer la méthode d'une session | `skills/phases/<phase>/SKILL.md` |
| changer ce qu'une session reçoit | `src/phases/prompts.ts` |
| changer ce qu'une session rend | `src/phases/schemas.ts` |
| changer un texte posté sur GitLab | `src/domain/comments.ts`, `mr-description.ts`, `status-note.ts` |
| changer l'enchaînement ou une boucle | `src/engine/steps/` |
| ajouter un réglage | `src/config/schema.ts` (valeur par défaut obligatoire) |
| ajouter une commande `/saver` | `src/domain/commands.ts` (parseur) puis `src/engine/commands.ts` ; son bouton éventuel dans `src/ui/actions.ts` |
| changer l'interface de suivi | `src/ui/render.ts` (HTML), `ui/styles.css` ; système visuel dans `DESIGN.md` |
| ajouter un point d'extension aux plugins | `src/plugins/manifest.ts`, contrat `Extensions` de `src/contracts.ts`, puis l'étape concernée ; documenter dans `agent-skill/sprintsaver/SKILL.md` |

## Qualité

- `npm run check` avant chaque commit : typecheck strict, Biome (lint et format), tests.
- Chaque changement de comportement s'accompagne d'un test dans `tests/`, même arborescence que `src/`.
- Après une modification des prompts, des skills ou du moteur : `npm run e2e:local` (vraies sessions Claude sur un GitLab simulé).
