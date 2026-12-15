#!/usr/bin/env node
import { Command, CommanderError, InvalidArgumentError } from "commander";
import { ConfigError } from "../config/load.js";
import { LockError } from "../state/lock.js";
import { InvalidRunOption } from "../engine/processor.js";
import { runInit } from "./init.js";
import { watchCommand } from "./watch.js";
import { runCommand } from "./run.js";
import { statusCommand } from "./status.js";
import { doctorCommand } from "./doctor.js";
import { DEFAULT_UI_PORT, uiCommand } from "./ui.js";
import { PluginError } from "../plugins/install.js";
import { SkillError } from "../plugins/user-skills.js";
import {
  agentSkillCommand,
  configCheckCommand,
  configDefaultCommand,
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
  .description("Prend en charge les tickets GitLab étiquetés et livre une merge request prête à relire.");

const collect = (v: string, prev: string[]) => [...prev, v];

program
  .command("init")
  .description(
    "Configure SprintSaver : connexion GitLab (glab), projets suivis et, pour chaque projet, une config proposée par l'agent de configuration (commandes vérifiées par une exécution réelle, statuts, labels), à valider avant toute écriture",
  )
  .option("--project <chemin>", "projet GitLab à configurer (groupe/projet ou URL) ; répétable", collect, [])
  .option("--yes", "aucune question : accepte les propositions, garde les valeurs existantes ou par défaut pour le reste")
  .option(
    "--dry-run",
    "aucune écriture sur GitLab ni dans la config de SprintSaver : la config produite est affichée, ou écrite dans --output",
  )
  .option("--output <fichier>", "écrit la config produite dans ce fichier au lieu de la config de SprintSaver")
  .option("--url <adresse>", "instance GitLab (défaut : config existante, sinon https://gitlab.com)")
  .option("--username <nom>", "jeton de projet : ton username GitLab, à qui assigner les MR (utile avec --yes)")
  .option("--no-agent", "sans agent de configuration : détection simple et questions champ par champ")
  .addHelpText(
    "after",
    `
Comportement :
  Sans option, init pose ses questions (instance, projets, auteur des commits) et, pour chaque projet, affiche
  la config proposée par l'agent : valider, modifier un champ, revérifier les commandes, ignorer le projet ou
  tout annuler. Les labels manquants et la config ne sont écrits qu'après validation.

  --yes        aucune question. Projets : ceux de --project, sinon ceux de la config existante (les autres projets
               déjà suivis restent inchangés). Instance : --url, sinon celle de l'URL passée à --project, sinon
               la config existante, sinon https://gitlab.com. glab doit déjà être connecté. Auteur des commits :
               config existante, sinon compte GitLab, sinon config git globale. Une config dont les commandes
               ne passent pas la vérification est acceptée avec un avertissement.
  --dry-run    rien n'est écrit sur GitLab (les labels à créer sont listés) ni dans la config de SprintSaver :
               la config est affichée sur la sortie standard, ou écrite dans --output. Le clone de référence et
               les worktrees jetables de vérification restent créés dans $SPRINTSAVER_HOME.
  La racine des données est $SPRINTSAVER_HOME (défaut ~/.sprintsaver). La recherche du checkout local parcourt
  les dossiers usuels du dossier personnel, ou ceux de $SPRINTSAVER_CHECKOUT_ROOTS (séparés par « : »).

Exemples :
  sprintsaver init
  sprintsaver init --yes --project groupe/projet
  sprintsaver init --yes --dry-run --project https://gitlab.example.com/groupe/projet --output /tmp/config.yaml`,
  )
  .action(
    action(
      (opts: { project: string[]; yes?: boolean; dryRun?: boolean; output?: string; url?: string; username?: string; agent: boolean }) =>
        runInit({
          projects: opts.project,
          yes: opts.yes === true,
          dryRun: opts.dryRun === true,
          agent: opts.agent,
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
  .argument("<ticket>", "ticket à traiter, sous la forme <projet>#<iid>")
  .description("Traite ce ticket tout de suite, label ou non")
  .option("--accept-ci", "livre un ticket bloqué pendant la CI sans pipeline vert (signalé dans la MR)")
  .action(action((ref: string, opts: { acceptCi?: boolean }) => runCommand(ref, opts)));

program
  .command("status")
  .description("Ticket en cours, tickets bloqués, livraisons récentes et file d'attente")
  .action(action(() => statusCommand()));

program
  .command("ui")
  .description("Interface de suivi dans le navigateur : ticket en cours en direct, action requise, backlog, livraisons")
  .option("--port <port>", `port local (défaut ${DEFAULT_UI_PORT}, ou le suivant s'il est pris)`, (v: string) => {
    const port = Number(v);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new InvalidArgumentError("port entre 1 et 65535 attendu");
    return port;
  })
  .option("--no-open", "n'ouvre pas le navigateur")
  .addHelpText(
    "after",
    `
La page lit ~/.sprintsaver (états, sessions, verrou de watch) et la file GitLab, et se met à jour toute seule.
Ses boutons postent la commande /saver correspondante en commentaire du ticket, avec ton compte glab :
watch la lit comme une commande tapée sur GitLab. Servie sur 127.0.0.1 seulement.`,
  )
  .action(
    action((opts: { port?: number; open: boolean }) =>
      uiCommand({ open: opts.open, ...(opts.port !== undefined ? { port: opts.port } : {}) }),
    ),
  );

program
  .command("doctor")
  .description("Vérifie la config, git, glab et sa connexion à chaque projet, Claude Code et les plugins")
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
  // --help, argument manquant : commander a déjà affiché le message.
  if (err instanceof CommanderError) process.exitCode = err.exitCode;
  else throw err;
}
