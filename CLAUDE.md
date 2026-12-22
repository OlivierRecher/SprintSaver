# SprintSaver

SprintSaver est un CLI TypeScript qui prend en charge les tickets GitLab ou GitHub `auto::ready` et livre une MR (ou PR) Ready. Vue d'ensemble : `docs/architecture.md`. Les décisions sont figées dans `docs/adr/0001-architecture-sprintsaver-v1.md` : lis-le avant de changer un comportement.

## Commandes

- `npm run check` avant chaque commit : typecheck, lint et format (Biome), tests. Séparément : `npm run typecheck`, `npm run lint` (`npm run format` corrige), `npm test` (vitest, aucun appel réseau ni modèle) et `npm run build` (tsc vers `dist/`).
- `npm run e2e:local [-- --ci-fail] [-- --opus] [-- --keep]` : banc d'essai avec le vrai moteur, le vrai git et de **vraies sessions Claude** (cela consomme du quota), sur un GitLab simulé. À lancer après toute modification des prompts, des skills ou du moteur.
- `npm run dev -- <commande>` : exécute le CLI depuis les sources.

## Carte du code

- `src/contracts.ts` : interfaces entre modules (GitLabApi, GitOps, AgentRunner, StateStore, TicketState). Le moteur ne dépend que de ces interfaces. `GitLabApi` est le port de la forge, GitLab ou GitHub (ADR amendement 12).
- `src/engine/` : moteur d'un ticket. `processor.ts` choisit comment reprendre le ticket (nouveau, bloqué, `retry`, `skip`, `fix`) ; `start.ts` pose l'état de chaque reprise ; `run.ts` (`TicketRun`) porte l'état, le temps actif, les sessions et la table `STEPS` qui associe chaque phase à son étape. Une étape par fichier dans `steps/` (prepare, analyse, write-tests, implement, tests, review, push, ci, rebase, deliver, showcase, rework, retro, block) ; `errors.ts` (blocage), `mr.ts` (titre et description de MR). `src/engine/commands.ts` : commandes `/saver` lues dans les commentaires (ADR amendement 8) ; `precedents.ts` (niveau des précédents, vérification de ceux en doute, solution reprise et son repli, ADR amendement 14) ; `resume.ts` (cibles de `retry <phase>`), `isolated.ts` (`run --isolated` : écritures sur le ticket retenues, ADR amendement 15), `queue.ts` (ticket suivant), `watch.ts` (boucle, poller de fond). `src/domain/commands.ts` : parseur pur.
- `src/config/effort.ts` (ADR amendement 13) : niveaux d'effort `low`, `medium`, `high`, seul endroit des modèles et efforts par phase, des étapes facultatives et des plafonds ; surcharges `effort.levels` de la config, choix du niveau d'un ticket, migration des anciennes clés `models` et `limits`. `src/config/agent-phases.ts` : phases agent et modèles.
- `src/phases/schemas.ts` : sorties structurées des sessions. `src/phases/prompts.ts` construit les prompts et le contexte.
- `src/agent/` : `runner.ts` (wrapper du Claude Agent SDK), `skills.ts` (sélection déterministe), `guard-hook.ts` (garde-fou PreToolUse), `gitlab-tools.ts` (MCP de la forge en lecture seule, serveur `gitlab` ou `github`). Pour `init` (ADR amendement 5) : `config-agent.ts` (agent de configuration, sortie structurée), `detect-commands.ts` (sous-agent des commandes et des versions de toolchain), `config-tools.ts` (outils MCP de l'agent, dont `verify_commands`).
- `src/init/` : partie déterministe de `init` autour de l'agent. `verify.ts` (exécution réelle des commandes dans un worktree jetable, politique d'exécution, extrait de sortie), `toolchains.ts` (sondes de version en lecture seule), `local-checkout.ts` (recherche bornée d'un checkout local, noms de ses fichiers ignorés), `proposal.ts` (normalisation, labels à créer, rendu de la proposition). `src/cli/init.ts` : questions, validation, `--yes`, `--dry-run` et écritures.
- `src/plugins/` (ADR amendement 9) : `manifest.ts` (schéma de `sprintsaver-plugin.yaml`), `registry.ts` (plugins installés, couches de skills, checks, reviewers, hooks d'événements), `extensions.ts` (contrat `Extensions` du moteur, exécution des événements), `install.ts` (new, link, install, remove), `user-skills.ts` (eject, apply, copies dépassées). `src/config/reference.ts` : JSON Schema et config commentée générés depuis le schéma zod. `src/cli/customize.ts` : commandes `config`, `plugin`, `skills`, `skill`. `agent-skill/sprintsaver/SKILL.md` : le mode d'emploi installé dans le Claude Code de l'utilisateur (`sprintsaver skill --install`) ; à tenir à jour avec chaque réglage ou point d'extension.
- `src/gitlab/` : client REST/GraphQL fait maison ; `glab-auth.ts` lit le jeton de la connexion glab (aucun jeton stocké par SprintSaver, ADR amendement 2).
- `src/github/` (ADR amendement 12) : même port pour GitHub. `rest.ts` (REST/GraphQL, github.com, `*.ghe.com`, GHES), `api.ts`, `actions.ts` (runs GitHub Actions d'un commit vus comme un pipeline), `discovery.ts` (init, doctor), `gh-auth.ts` (jeton de la connexion gh).
- `src/forge/` : commun aux deux forges. `http.ts` (client HTTP : retry, jeton relu sur un 401), `auth.ts` (fournisseurs de jeton), `connect.ts` (choix de la forge : CLI, jeton, client, utilisateur Basic de git), `discovery.ts` (découverte d'`init` et `doctor`). `src/domain/forge-terms.ts` : « MR » ou « PR » dans les textes postés. `src/git/gitops.ts` : clones, worktrees, commits, rebase. `src/state/` : état JSON, runs, verrou, `commands.ts` (curseurs de lecture des commandes et options en attente).
- `src/output-excerpt.ts` : extrait utile d'une sortie de commande ou d'un log de job CI (erreurs et fin, sans le bruit), partagé par `init` et la boucle CI.
- `src/process-env.ts` : environnement de toutes les commandes du projet (tickets, vérification d'`init`, sondes, sessions agent), sans les traces du gestionnaire de paquets qui a lancé SprintSaver.
- `src/domain/` : cases à cocher, description de MR, commentaires et commentaire de statut (textes en français), commandes `/saver`, patch de recette du skill projet.
- `skills/` : skills injectés dans les sessions (phases, types, projets, et `tools/chrome` pour les phases qui pilotent Chrome, ADR amendement 4).
- `tests/` : tests vitest, même arborescence que `src/` (`tests/engine/processor.test.ts` teste `src/engine/processor.ts`). Doubles en mémoire et faux `fetch` dans `tests/helpers/`. Aucun test ni double dans `src/`.

## Règles

- ESM NodeNext : les imports relatifs prennent l'extension `.js`. TypeScript strict.
- Seul l'orchestrateur écrit sur la forge (GitLab ou GitHub) et pousse. Les sessions agent ne commitent pas et ne poussent pas.
- Chaque changement de comportement s'accompagne d'un test vitest dans `tests/`. Le moteur se teste avec les doubles de `tests/helpers/fakes.ts`.
- Textes visibles par l'utilisateur en français. Aucun trailer `Co-Authored-By` dans les commits produits par l'outil.
