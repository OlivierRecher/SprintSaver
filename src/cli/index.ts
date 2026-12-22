#!/usr/bin/env node
import { Command, CommanderError, Option } from "commander";
import { ConfigError } from "../config/load.js";
import { TICKET_EFFORTS } from "../config/effort.js";
import { LockError } from "../state/lock.js";
import { InvalidRunOption } from "../engine/processor.js";
import { runInit } from "./init.js";
import { watchCommand } from "./watch.js";
import { runCommand, type RunOptions } from "./run.js";
import { statusCommand } from "./status.js";
import { doctorCommand } from "./doctor.js";
import { PluginError } from "../plugins/install.js";
import { SkillError } from "../plugins/user-skills.js";
import {
  agentSkillCommand,
  configCheckCommand,
  configDefaultCommand,
  configEffortCommand,
  configPathCommand,
  configSchemaCommand,
  pluginInstallCommand,
  pluginLinkCommand,
  pluginListCommand,
  pluginNewCommand,
  pluginRemoveCommand,
  skillsApplyCommand,
  skillsEjectCommand,
  skillsListCommand,
} from "./customize.js";

function action<A extends unknown[]>(fn: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      // process.exitCode plutôt que process.exit : laisse le logger (flux asynchrone) se vider.
      console.error(
        err instanceof ConfigError ||
          err instanceof LockError ||
          err instanceof InvalidRunOption ||
          err instanceof PluginError ||
          err instanceof SkillError
          ? err.message
          : err instanceof Error
            ? (err.stack ?? err.message)
            : String(err),
      );
      process.exitCode = 1;
    }
  };
}

const program = new Command();
program
  .exitOverride()
  .name("sprintsaver")
  .description("Prend en charge les tickets GitLab ou GitHub étiquetés et livre une merge request (ou pull request) prête à relire.");

const collect = (v: string, prev: string[]) => [...prev, v];

program
  .command("init")
  .description(
    "Configure SprintSaver : forge et connexion (glab pour GitLab, gh pour GitHub), projets suivis et, pour chaque projet, une config proposée par l'agent de configuration (commandes vérifiées par une exécution réelle, statuts, labels), à valider avant toute écriture",
  )
  .option("--project <chemin>", "projet à configurer (groupe/projet, owner/repo ou URL) ; répétable", collect, [])
  .option("--yes", "aucune question : accepte les propositions, garde les valeurs existantes ou par défaut pour le reste")
  .option(
    "--dry-run",
    "aucune écriture sur la forge ni dans la config de SprintSaver : la config produite est affichée, ou écrite dans --output",
  )
  .option("--output <fichier>", "écrit la config produite dans ce fichier au lieu de la config de SprintSaver")
  .addOption(
    new Option(
      "--forge <forge>",
      "forge des tickets (défaut : déduite de l'URL, sinon config existante, sinon question ; gitlab avec --yes)",
    ).choices(["gitlab", "github"]),
  )
  .option("--url <adresse>", "instance de la forge (défaut : config existante, sinon https://gitlab.com ou https://github.com)")
  .option(
    "--username <nom>",
    "jeton sans utilisateur (jeton de projet, GitHub App) : ton username, à qui assigner les MR (utile avec --yes)",
  )
  .option("--no-agent", "sans agent de configuration : détection simple et questions champ par champ")
  .addHelpText(
    "after",
    `
Comportement :
  Sans option, init pose ses questions (forge, instance, projets, auteur des commits) et, pour chaque projet, affiche
  la config proposée par l'agent : valider, modifier un champ, revérifier les commandes, ignorer le projet ou
  tout annuler. Les labels manquants et la config ne sont écrits qu'après validation.

  --yes        aucune question. Projets : ceux de --project, sinon ceux de la config existante (les autres projets
               déjà suivis restent inchangés). Forge : --forge, sinon celle de l'URL, sinon la config existante,
               sinon GitLab. Instance : --url, sinon celle de l'URL passée à --project, sinon la config
               existante, sinon https://gitlab.com ou https://github.com. glab (ou gh) doit déjà être connecté.
               Auteur des commits : config existante, sinon compte de la forge, sinon config git globale. Une config dont les commandes
               ne passent pas la vérification est acceptée avec un avertissement.
  --dry-run    rien n'est écrit sur la forge (les labels à créer sont listés) ni dans la config de SprintSaver :
               la config est affichée sur la sortie standard, ou écrite dans --output. Le clone de référence et
               les worktrees jetables de vérification restent créés dans $SPRINTSAVER_HOME.
  La racine des données est $SPRINTSAVER_HOME (défaut ~/.sprintsaver). La recherche du checkout local parcourt
  les dossiers usuels du dossier personnel, ou ceux de $SPRINTSAVER_CHECKOUT_ROOTS (séparés par « : »).

Exemples :
  sprintsaver init
  sprintsaver init --yes --project groupe/projet
  sprintsaver init --yes --project https://github.com/owner/repo
  sprintsaver init --yes --dry-run --project https://gitlab.example.com/groupe/projet --output /tmp/config.yaml`,
  )
  .action(
    action(
      (opts: {
        project: string[];
        yes?: boolean;
        dryRun?: boolean;
        output?: string;
        forge?: "gitlab" | "github";
        url?: string;
        username?: string;
        agent: boolean;
      }) =>
        runInit({
          projects: opts.project,
          yes: opts.yes === true,
          dryRun: opts.dryRun === true,
          agent: opts.agent,
          ...(opts.forge ? { forge: opts.forge } : {}),
          ...(opts.output ? { output: opts.output } : {}),
          ...(opts.url ? { url: opts.url } : {}),
          ...(opts.username ? { username: opts.username } : {}),
        }),
    ),
  );

program
  .command("watch")
  .description("Surveille les projets et traite les tickets étiquetés, un à la fois (Ctrl+C : arrêt après la phase en cours)")
  .action(action(() => watchCommand()));

program
  .command("run")
  .argument("<ticket>", "ticket à traiter : <projet>#<iid> ou son URL sur la forge")
  .description("Traite ce ticket tout de suite, label ou non")
  .option("--accept-ci", "livre un ticket bloqué pendant la CI sans pipeline vert (signalé dans la MR)")
  .option(
    "--isolated",
    "essai sur un cas concret : seule la MR est produite, aucun label, statut ni commentaire sur le ticket, aucun événement de plugin",
  )
  .option("--config <fichier>", "config à utiliser au lieu de celle de SprintSaver (ex. produite par init --dry-run --output)")
  .addOption(
    new Option("--effort <niveau>", "niveau d'effort de ce ticket, gardé pour la suite (voir `sprintsaver config effort`)").choices([
      ...TICKET_EFFORTS,
    ]),
  )
  .addHelpText(
    "after",
    `
Mode isolé (--isolated) :
  La branche est poussée et la MR créée comme d'habitude, mais sans « Closes #iid » : le merge ne ferme pas le ticket.
  Les labels, statuts, commentaires et cases à cocher qui auraient été écrits sur le ticket sont affichés dans le
  terminal. L'état du passage est rangé à part ($SPRINTSAVER_HOME/state-isolated) : watch, status et les commandes
  /saver ne le voient pas. Relancez la même commande pour reprendre un passage interrompu ou bloqué.

Exemples :
  sprintsaver run mon-projet#42
  sprintsaver run --isolated https://gitlab.example.com/groupe/projet/-/issues/42
  sprintsaver init --dry-run --project https://gitlab.example.com/groupe/projet --output /tmp/essai.yaml
  sprintsaver run --isolated --config /tmp/essai.yaml https://gitlab.example.com/groupe/projet/-/issues/42`,
  )
  .action(action((ref: string, opts: RunOptions) => runCommand(ref, opts)));

program
  .command("status")
  .description("Ticket en cours, tickets bloqués, livraisons récentes et file d'attente")
  .action(action(() => statusCommand()));

program
  .command("doctor")
  .description("Vérifie la config, git, la connexion à la forge (glab ou gh) et Claude Code")
  .option("--smoke", "lance aussi une courte session agent de test")
  .action(action((opts: { smoke?: boolean }) => doctorCommand(opts)));

// ---------------------------------------------------------------------------
// Personnalisation (ADR, amendement 9)
// ---------------------------------------------------------------------------

const config = program.command("config").description("Config de SprintSaver : emplacement, référence commentée, validation");
config
  .command("path")
  .description("Affiche l'emplacement de la config")
  .action(() => configPathCommand());
config
  .command("default")
  .description("Affiche la config complète : chaque clé, sa description et sa valeur par défaut")
  .action(() => configDefaultCommand());
config
  .command("check")
  .argument("[fichier]", "config à vérifier (défaut : la config de SprintSaver)")
  .description("Valide la config et les plugins installés")
  .action(action((file?: string) => configCheckCommand(file)));
config
  .command("schema")
  .description("Affiche le JSON Schema de la config, pour l'autocomplétion dans l'éditeur")
  .action(() => configSchemaCommand());
config
  .command("effort")
  .description("Affiche les niveaux d'effort effectifs : modèle et effort par phase, étapes, plafonds")
  .option("--project <nom>", "niveau par défaut de ce projet")
  .action(action((opts: { project?: string }) => configEffortCommand(opts)));

const plugin = program.command("plugin").description("Plugins : checks, reviewers, événements et skills ajoutés à SprintSaver");
plugin
  .command("list")
  .description("Plugins installés, ce qu'ils ajoutent, et ceux écartés")
  .action(() => pluginListCommand());
plugin
  .command("new")
  .argument("<id>", "identifiant du plugin (ex. acme.qualite)")
  .description("Crée le squelette d'un plugin dans ~/.sprintsaver/plugins/<id>")
  .action(action((id: string) => pluginNewCommand(id)));
plugin
  .command("link")
  .argument("<dossier>", "dossier du plugin")
  .description("Lie un plugin en cours d'écriture (ses modifications s'appliquent sans réinstaller)")
  .action(action((dir: string) => pluginLinkCommand(dir)));
plugin
  .command("install")
  .argument("<url>", "dépôt git du plugin")
  .description("Installe un plugin après avoir montré chaque commande qu'il lancera")
  .option("--yes", "installe sans demander confirmation")
  .action(action((url: string, opts: { yes?: boolean }) => pluginInstallCommand(url, opts)));
plugin
  .command("remove")
  .argument("<id>", "identifiant du plugin")
  .description("Retire un plugin (un plugin lié n'est que délié)")
  .option("--yes", "supprime sans demander confirmation")
  .action(action((id: string, opts: { yes?: boolean }) => pluginRemoveCommand(id, opts)));

const skills = program.command("skills").description("Skills des sessions : tes compléments et remplacements (~/.sprintsaver/skills)");
skills
  .command("list")
  .description("Skills personnalisés, par plugin et par l'utilisateur")
  .action(() => skillsListCommand());
skills
  .command("eject")
  .argument("<chemin>", "skill de SprintSaver, ex. phases/review ou types/bug")
  .description("Copie un skill de SprintSaver dans ~/.sprintsaver/skills pour l'adapter")
  .action(action((path: string) => skillsEjectCommand(path)));
skills
  .command("apply")
  .argument("<patch>", "patch proposé par la rétro ou la session de captures")
  .description("Applique un patch de skills à ~/.sprintsaver/skills")
  .action(action((patch: string) => skillsApplyCommand(patch)));

program
  .command("skill")
  .description("Mode d'emploi de SprintSaver pour ton agent Claude Code (affiché, ou installé avec --install)")
  .option("--install", "installe le skill dans ~/.claude/skills/sprintsaver")
  .action(action((opts: { install?: boolean }) => agentSkillCommand(opts)));

try {
  await program.parseAsync(process.argv);
} catch (err) {
  // --help, --version, argument manquant : commander a déjà affiché le message.
  if (err instanceof CommanderError) process.exitCode = err.exitCode;
  else throw err;
}
