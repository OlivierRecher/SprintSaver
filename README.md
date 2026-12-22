# SprintSaver

**Du ticket prêt à la merge request relue, sans intervention.**

SprintSaver est un CLI qui prend en charge les tickets GitLab ou GitHub étiquetés `auto::ready` et livre, pour chacun, une merge request (ou pull request) **Ready** : tests écrits d'abord, code, review indépendante, CI verte, critères d'acceptation cochés. Il ne reste qu'à relire et merger.

Le travail d'ingénierie est confié à des sessions Claude, une par phase, guidées par des skills. L'orchestration (statuts, boucles, plafonds, git, forge) est du code déterministe : seul l'orchestrateur écrit sur la forge et pousse.

## Fonctionnement

1. **Analyse.** Le ticket est lu en entier (description, commentaires, captures, tickets liés). Chaque case à cocher est classée testable ou non, un plan est publié en commentaire. Une ambiguïté qui changerait le résultat devient une question à l'auteur.
2. **Précédents.** Les tickets fermés et leurs MR sont recherchés. Si l'un avait la même cause, sa solution est reprise et adaptée ; si elle ne fait pas passer les tests, elle est écartée et le code repart de zéro.
3. **Tests puis code.** Des tests qui prouvent les critères sont écrits avant le code (red-first), puis l'implémentation les fait passer.
4. **Boucles de qualité.** Tests locaux, review indépendante (le relecteur n'a pas écrit le code), vérification que chaque critère est réellement asserté, CI : chaque échec part en correction, jusqu'à un plafond.
5. **Livraison.** Rebase, description de MR rédigée (captures avant/après pour l'interface, diff des contrats pour les données et les API), MR passée en Ready et assignée, cases prouvées cochées sur le ticket.

Un plafond atteint ou une question sans réponse passe le ticket « bloqué », avec un commentaire qui dit pourquoi et comment reprendre. Un commentaire de statut suit l'avancement en direct.

## Exemple d'utilisation

Le ticket [claude-empreinte#1](https://github.com/OlivierRecher/claude-empreinte/issues/1), étiqueté `auto::ready` sur GitHub, a été pris en charge puis livré en pull request Ready en 22 minutes. Dans le fil du ticket, on voit les labels changer d'étape, le commentaire de statut se mettre à jour, la prise en charge avec son plan, puis l'annonce de la PR prête à relire.

![Fil d'un ticket GitHub traité par SprintSaver](docs/images/exemple-fil-ticket.png)

## Démarrage rapide

Prérequis : Node.js ≥ 22, git ≥ 2.30, Claude Code connecté (sans `ANTHROPIC_API_KEY`), et `glab` (GitLab) ou `gh` (GitHub) connecté. Aucun jeton n'est stocké par SprintSaver.

```bash
npm install && npm run build && npm link
sprintsaver init              # forge, projets, config proposée et vérifiée sur la machine
sprintsaver doctor --smoke    # vérifie l'ensemble, mini-session Claude comprise
sprintsaver watch             # traite les tickets auto::ready, un à la fois
```

`init` confie à un agent la détection des commandes de setup, build et test du projet (versions de toolchain comprises), puis les **exécute réellement** dans un worktree jetable avant d'écrire la config.

## Utilisation

| Commande | Effet |
|---|---|
| `sprintsaver watch` | Boucle continue : interroge la forge et traite un ticket à la fois |
| `sprintsaver run <projet>#<iid>` | Traite immédiatement un ticket donné (ou son URL) |
| `sprintsaver run --isolated <url>` | Essai sur un ticket : la MR seule, rien d'écrit sur le ticket |
| `sprintsaver status` | Ticket en cours, tickets bloqués, livraisons récentes, file d'attente |
| `sprintsaver doctor` | Diagnostic de la config, des connexions et des plugins |

Le pilotage se fait aussi depuis la forge, par commentaire : `/saver retry`, `/saver plan` puis `/saver go`, `/saver skip ci`, `/saver fix` (retouches d'une MR livrée), `/saver effort high`… La liste complète : `/saver help`.

## Niveaux d'effort

Chaque ticket est traité à un niveau, `low`, `medium` (par défaut) ou `high`, qui fixe en un seul endroit son coût : modèle et effort de raisonnement de chaque phase, étapes facultatives (sessions de review, captures, rétro…) et plafonds. Les phases de jugement (analyse, review, vérification) restent sur Opus ; les phases de code, vérifiées en aval, descendent sur Sonnet en `low`. Valeurs effectives : `sprintsaver config effort`.

## Personnalisation

Tout se règle dans `~/.sprintsaver/`, sans toucher au code : config commentée (`sprintsaver config default`), skills projet et compléments de méthode, plugins (commandes avant la review, angles de review supplémentaires, événements). Après chaque ticket, une rétro peut proposer d'améliorer les skills. `sprintsaver skill --install` apprend tout cela à Claude Code, qui peut alors faire les réglages pour vous.

## Documentation

- [Guide d'utilisation](docs/guide.md) : connexion GitLab et GitHub, installation détaillée, commandes `/saver`, niveaux d'effort, personnalisation, données locales.
- [Architecture](docs/architecture.md) : carte du code et points d'extension.
- [ADR 0001](docs/adr/0001-architecture-sprintsaver-v1.md) : décisions et leurs raisons.

## Développement

```bash
npm run check           # typecheck, lint, format, tests (aucun appel réseau ni modèle)
npm run dev -- status   # exécuter depuis les sources
npm run e2e:local       # banc bout en bout avec de vraies sessions Claude (consomme du quota)
```

## Limites

- Aucune restriction sur qui peut poser `auto::ready` ; les sessions tournent sans sandbox (un garde-fou bloque les push et les écritures hors du worktree).
- Un ticket à la fois, sur un poste où `watch` tourne.
