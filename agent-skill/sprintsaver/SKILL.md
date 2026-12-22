---
name: sprintsaver
description: Régler et personnaliser SprintSaver, l'outil qui traite les tickets GitLab ou GitHub `auto::ready` jusqu'à une MR (ou PR) prête : config, skills des sessions, plugins (checks, reviewers, événements), commandes `/saver`. À utiliser dès que l'utilisateur veut changer le comportement de SprintSaver, ajouter une vérification, adapter une phase, couper une option, diagnostiquer une config ou écrire un plugin.
---

# SprintSaver : régler et personnaliser

SprintSaver prend un ticket GitLab ou GitHub étiqueté `auto::ready`, écrit les tests de ses cases à cocher, le code, boucle sur tests, review et CI, puis livre une MR Ready (une pull request sur GitHub). Chaque phase est une session Claude guidée par un skill ; l'enchaînement est du code fixe.

Tout ce que l'utilisateur règle vit dans `~/.sprintsaver/` (ou `$SPRINTSAVER_HOME`). **Ne modifie jamais le dépôt de SprintSaver lui-même** : chaque besoin ci-dessous a sa place dans `~/.sprintsaver/`.

## Avant d'agir

1. `sprintsaver config path` : où est la config.
2. `sprintsaver plugin list` et `sprintsaver skills list` : ce qui est déjà personnalisé.
3. Après chaque modification : `sprintsaver config check` (config et plugins), puis `sprintsaver doctor` si besoin.

## Choisir le bon levier

| Besoin | Levier |
|---|---|
| couper une option, changer un délai, le label | `config.yaml` (référence complète commentée : `sprintsaver config default`) |
| changer un modèle, l'effort d'une phase, le nombre de reviews, un plafond | `config.yaml`, `effort.levels.<niveau>` (valeurs effectives : `sprintsaver config effort`) |
| traiter un ticket plus ou moins à fond | niveau d'effort : `/saver effort low\|medium\|high`, `run --effort`, `effort` du projet ou `effort.default` |
| commande de setup ou de test d'un projet | `config.yaml`, section du projet (ou relancer `sprintsaver init`) |
| apprendre un fait durable sur un projet (service à lancer, convention, piège) | `~/.sprintsaver/skills/projects/<projet>.md` |
| changer la méthode d'une phase (review, analyse…) | skill de l'utilisateur, en complément ou en remplacement |
| faire passer une commande avant la review (lint, typecheck, audit) | plugin, `checks` |
| ajouter un angle de review (sécurité, accessibilité, performances) | plugin, `reviewers` |
| réagir à un ticket pris, bloqué, livré (notification, ticket lié) | plugin, `events` |

## Config (`~/.sprintsaver/config.yaml`)

YAML validé par un schéma : `sprintsaver config default` affiche toutes les clés avec leur description et leur valeur par défaut. Les clés courantes : `forge` (`kind: gitlab` ou `github`, `url`, `username`, `userId` ; une seule forge par config), `effort` (niveaux d'effort, ci-dessous), `limits.commandTimeoutMin` et `limits.ciTimeoutMin` (délais d'attente), `retro.enabled`, `screenshots.enabled`, `chrome.enabled`, `commands.allowedUsers`, et pour chaque projet `setupCommand`, `testCommand`, `testMode` (`local` ou `ci-only`), `worktreeInclude`, `effort`. `models` ne porte plus que les modèles de l'agent d'`init` (`init`, `detect-commands`). **Jamais de jeton dans la config** : la connexion est celle de `glab` (GitLab) ou de `gh` (GitHub). Sur GitHub, `ciSource` n'a pas d'effet (tous les workflows GitHub Actions du commit sont suivis) et les statuts sont des labels. Une ancienne section `gitlab:` est migrée en `forge` au chargement.

### Niveaux d'effort

Un ticket est traité au niveau `low`, `medium` (défaut) ou `high`. Les phases sont rangées par rôle : jugement (analyse, review, vérification des critères : Opus à tous les niveaux, `xhigh` dès `medium`), code (Sonnet en `low`, les tests un cran sous le code), corrections (Sonnet en `low` ; tests rouges et findings sur Sonnet jusqu'à `medium`, CI et conflits sur Opus dès `medium`), rédaction et outils (Sonnet partout). Le niveau fixe tout ce que le ticket coûte : modèle et effort de raisonnement de chaque phase, nombre de sessions de review, reviewers des plugins, captures, Chrome, rétro, plafonds d'itérations, durée maximale et tours par session. **Commence toujours par `sprintsaver config effort`** : il affiche le tableau effectif des trois niveaux (surcharges marquées d'un `*`) ; `--project <nom>` ajoute le niveau des tickets de ce projet.

- Niveau d'un ticket : `/saver effort high` en commentaire, `sprintsaver run <projet>#<iid> --effort high`, sinon `effort` du projet, sinon `effort.default`.
- Régler un niveau : `effort.levels.<niveau>` surcharge clé par clé les valeurs de l'outil. N'écris que ce qui change.

```yaml
effort:
  default: medium
  levels:
    low:
      phases:
        implement: { model: claude-opus-5-5, effort: high }   # effort : low, medium, high, xhigh, max
      steps: { retro: true }       # reviewSessions, pluginReviewers, screenshots, chrome, retro, precedentCheck
    high:
      limits: { testFix: 10, maxDurationMin: 360 }   # testFix, review, ci, maxDurationMin, maxTurnsPerSession
projects:
  - name: boutique
    effort: low                    # tickets de ce projet en low par défaut
```

- Phases réglables : analyse, precedent-check, write-tests, implement, test-fix, review, review-fix, verify-criteria, ci-fix, rework, rebase-fix, mr-writeup, ui-captures, retro.
- `screenshots.enabled`, `chrome.enabled` (et `chrome.phases`) et `retro.enabled` coupent leur étape à tous les niveaux ; les options de ticket `opus` et `no-chrome` passent avant le niveau.
- Une ancienne config (`models.<phase>`, `limits.testFix`…) est migrée au chargement en surcharges du niveau `medium`.

## Skills des sessions

Les skills de SprintSaver sont organisés ainsi (chemins relatifs à `skills/`) :

- `phases/<phase>/SKILL.md` : analyse, precedent-check, write-tests, implement, test-fix, review, review-fix, verify-criteria, ci-fix, rework, rebase-fix, mr-writeup, ui-captures, retro ;
- `types/bug/SKILL.md`, `types/feature/SKILL.md` ;
- `tools/chrome/SKILL.md` ;
- `projects/<projet>.md` : connaissances d'un projet (gabarit : `projects/_template.md`).

Un fichier au même chemin dans `~/.sprintsaver/skills/` (ou dans le `skills/` d'un plugin) **s'ajoute** au skill de SprintSaver. Avec `mode: replace` dans son frontmatter, il le **remplace**. Ordre d'application : SprintSaver, puis les plugins (par id), puis l'utilisateur.

- Pour compléter : crée le fichier avec uniquement le complément, sans frontmatter.
- Pour réécrire : `sprintsaver skills eject phases/review` copie l'original avec `mode: replace` ; modifie la copie. `doctor` signale une copie dont l'original a changé depuis.
- Un skill projet : faits généraux et vérifiables, moins de 80 lignes, jamais le récit d'un ticket ni un secret.

Après chaque ticket, la rétro peut proposer un patch (`~/.sprintsaver/runs/<projet>-<iid>/retro.patch`). Montre-le à l'utilisateur ; s'il l'accepte : `sprintsaver skills apply <patch>`.

## Plugins

Un plugin est un dossier `~/.sprintsaver/plugins/<id>/` avec un manifeste `sprintsaver-plugin.yaml`. Il est actif dès qu'il est installé.

```yaml
id: acme.qualite                # = nom du dossier
description: Lint et revue sécurité
version: 0.1.0
projects: [boutique]            # facultatif ; absent : tous les projets
checks:                         # après la commande de test ; un échec part en correction
  - name: lint
    run: npm run lint           # lancée dans le worktree du ticket
    timeoutMin: 10              # facultatif
reviewers:                      # une session de review de plus, guidée par ce skill
  - name: sécurité
    skill: reviewers/securite.md
events:                         # ne bloquent jamais le ticket ; délai de 30 s
  - on: ticket.delivered        # ticket.picked | ticket.blocked | ticket.delivered | mr.reworked
    run: ./notifier.sh          # lancée dans le dossier du plugin
```

- `sprintsaver plugin new <id>` crée le squelette commenté ; `plugin link <dossier>` lie un plugin en cours d'écriture ; `plugin install <url git>` installe après avoir montré chaque commande ; `plugin remove <id>`.
- `sprintsaver run --isolated` ne lance aucun événement (checks et reviewers tournent).
- Un événement arrive en JSON sur l'entrée standard (`event`, `project`, `iid`, `title`, `issueUrl`, `branch`, `mrUrl`, `reason`) ; `$SPRINTSAVER_EVENT` porte son nom.
- Le skill d'un reviewer décrit l'angle et ce qui est bloquant ; une autre session fait déjà la review générale.
- Un check doit sortir en code 0 quand tout va bien et afficher une sortie qui aide à corriger.
- Les plugins tournent avec les droits de l'utilisateur, sans sandbox : n'installe un plugin tiers qu'avec son accord explicite, après lui avoir montré ses commandes. Un plugin ne reçoit aucun jeton et n'écrit jamais sur la forge.

## Piloter un ticket depuis la forge

En commentaire du ticket ou de la MR (PR sur GitHub), une commande par ligne : `/saver status`, `retry [phase] [consigne]`, `skip ci`, `skip review`, `plan` puis `go`, `stop`, `abort`, `fix [consigne]` (retouche d'une MR livrée), `next`, `effort low|medium|high`, `opus`, `budget 4h`, `no-chrome`, `restart confirm`. `/saver help` les liste.
