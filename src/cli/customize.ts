/**
 * Commandes de personnalisation (ADR, amendement 9) : `config`, `plugin`, `skills` et `skill`.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { confirm } from "@inquirer/prompts";
import {
  BUILTIN_EFFORT_LEVELS,
  effortLevelSettings,
  PHASE_GROUPS,
  TICKET_EFFORTS,
  ticketEffort,
  type EffortLevelSettings,
} from "../config/effort.js";
import { findProject, loadConfig } from "../config/load.js";
import type { Config, ProjectConfig } from "../config/schema.js";
import { paths, skillsDir, toolRoot } from "../config/paths.js";
import { configJsonSchema, defaultConfigYaml } from "../config/reference.js";
import { describePlugin, installPlugin, linkPlugin, newPlugin, removePlugin, renderPluginList } from "../plugins/install.js";
import { loadPlugins } from "../plugins/registry.js";
import { applySkillPatch, ejectSkill, listSkillOverrides } from "../plugins/user-skills.js";

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

/** `config effort` : niveaux d'effort effectifs (ADR, amendement 13). */
export async function configEffortCommand(opts: { project?: string } = {}): Promise<void> {
  const config = await loadConfig();
  const project = opts.project ? findProject(config, opts.project) : undefined;
  console.log(renderEffortLevels(config, project));
}

/** Tableau des niveaux : valeurs de l'outil surchargées par la config, marquées d'un astérisque. */
export function renderEffortLevels(
  config: Pick<Config, "effort" | "screenshots" | "chrome" | "retro" | "projects">,
  project?: ProjectConfig,
): string {
  const levels = TICKET_EFFORTS.map((level) => ({ effective: effortLevelSettings(config, level), builtin: BUILTIN_EFFORT_LEVELS[level] }));
  const cell = (pick: (s: EffortLevelSettings) => string) =>
    levels.map((l) => `${pick(l.effective)}${pick(l.effective) !== pick(l.builtin) ? " *" : ""}`);
  const yes = (b: boolean) => (b ? "oui" : "non");
  const rows: string[][] = [
    ["", ...TICKET_EFFORTS],
    ["Sessions (modèle · effort), par rôle de la phase"],
    ...PHASE_GROUPS.flatMap((g) => [
      [`  ${g.label} : ${g.why}`],
      ...g.phases.map((p) => [`    ${p}`, ...cell((s) => `${s.phases[p].model} · ${s.phases[p].effort}`)]),
    ]),
    ["Étapes"],
    ["  sessions de review", ...cell((s) => String(s.steps.reviewSessions))],
    ["  reviewers des plugins", ...cell((s) => yes(s.steps.pluginReviewers))],
    ["  vérification des précédents", ...cell((s) => yes(s.steps.precedentCheck))],
    ["  captures", ...cell((s) => yes(s.steps.screenshots))],
    ["  Chrome", ...cell((s) => yes(s.steps.chrome))],
    ["  rétro", ...cell((s) => yes(s.steps.retro))],
    ["Plafonds"],
    ["  test/fix", ...cell((s) => String(s.limits.testFix))],
    ["  review", ...cell((s) => String(s.limits.review))],
    ["  CI", ...cell((s) => String(s.limits.ci))],
    ["  durée", ...cell((s) => `${s.limits.maxDurationMin} min`)],
    ["  tours par session", ...cell((s) => String(s.limits.maxTurnsPerSession))],
  ];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.filter((r) => r.length > 1).map((r) => (r[i] ?? "").length)));
  const table = rows.map((r) =>
    r.length === 1
      ? r[0]!
      : r
          .map((c, i) => c.padEnd(widths[i] ?? 0))
          .join("   ")
          .trimEnd(),
  );

  const head = [`Niveau par défaut : ${config.effort.default} (effort.default)`];
  for (const p of config.projects.filter((x) => x.effort !== undefined)) head.push(`Projet ${p.name} : ${p.effort}`);
  if (project) head.push(`Tickets de ${project.name} : ${ticketEffort(config, project)}`);

  const notes: string[] = [];
  if (levels.some((l) => JSON.stringify(l.effective) !== JSON.stringify(l.builtin))) notes.push("* : surchargé dans effort.levels.");
  if (!config.screenshots.enabled) notes.push("screenshots.enabled: false coupe les captures à tous les niveaux.");
  if (!config.chrome.enabled) notes.push("chrome.enabled: false coupe Chrome à tous les niveaux.");
  if (!config.retro.enabled) notes.push("retro.enabled: false coupe la rétro à tous les niveaux.");
  notes.push(
    "Chrome ne s'ouvre que pour les phases de chrome.phases. Les options `opus` et `no-chrome` d'un ticket passent avant son niveau.",
    `Surcharges : effort.levels.<niveau> dans ${paths.config()}. Par ticket : \`/saver effort <niveau>\` ou \`sprintsaver run <projet>#<iid> --effort <niveau>\`.`,
  );
  return [...head, "", ...table, "", ...notes].join("\n");
}

export function configPathCommand(): void {
  console.log(paths.config());
}

export function configDefaultCommand(): void {
  process.stdout.write(defaultConfigYaml());
}

export function configSchemaCommand(): void {
  console.log(JSON.stringify(configJsonSchema(), null, 2));
}

/** Valide la config et les plugins ; code de sortie 1 si l'une ou l'autre pose problème. */
export async function configCheckCommand(file?: string): Promise<void> {
  const config = await loadConfig(file ?? paths.config());
  const set = loadPlugins();
  console.log(`Config valide : ${config.projects.length} projet(s) (${config.projects.map((p) => p.name).join(", ") || "aucun"})`);
  console.log(`Plugins : ${set.plugins.length} actif(s)${set.plugins.length > 0 ? ` (${set.plugins.map((p) => p.id).join(", ")})` : ""}`);
  for (const e of set.errors) console.log(`[écarté] plugin ${e.entry} : ${e.message}`);
  const known = new Set(config.projects.map((p) => p.name));
  for (const p of set.plugins) {
    for (const name of p.manifest.projects ?? []) {
      if (!known.has(name)) console.log(`[attention] plugin ${p.id} : projet inconnu « ${name} »`);
    }
  }
  if (set.errors.length > 0) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// plugin
// ---------------------------------------------------------------------------

export function pluginListCommand(): void {
  console.log(renderPluginList(loadPlugins()));
}

export async function pluginNewCommand(id: string): Promise<void> {
  const dir = await newPlugin(id);
  console.log(`Plugin créé : ${dir}\nÉdite sprintsaver-plugin.yaml, puis vérifie avec \`sprintsaver plugin list\`.`);
}

export async function pluginLinkCommand(dir: string): Promise<void> {
  const plugin = await linkPlugin(dir);
  console.log(`Plugin lié :\n${describePlugin(plugin)}`);
}

export async function pluginInstallCommand(url: string, opts: { yes?: boolean }): Promise<void> {
  const plugin = await installPlugin(url, async (summary) => {
    console.log(`${summary}\n\nCe plugin tournera avec tes droits, sans sandbox : ses commandes sont listées ci-dessus.`);
    return opts.yes === true || confirm({ message: "Installer ce plugin ?", default: false });
  });
  console.log(plugin ? `Plugin ${plugin.id} installé dans ${plugin.dir}` : "Installation annulée.");
}

export async function pluginRemoveCommand(id: string, opts: { yes?: boolean }): Promise<void> {
  const removed = await removePlugin(id, (message) => (opts.yes ? Promise.resolve(true) : confirm({ message, default: false })));
  console.log(removed ? `Plugin ${id} retiré.` : "Rien n'a été supprimé.");
}

// ---------------------------------------------------------------------------
// skills
// ---------------------------------------------------------------------------

export function skillsListCommand(): void {
  const overrides = listSkillOverrides(loadPlugins());
  console.log(`Skills de SprintSaver : ${skillsDir()}`);
  if (overrides.length === 0) {
    console.log("Aucun skill personnalisé. `sprintsaver skills eject <chemin>` en copie un pour l'adapter.");
    return;
  }
  for (const o of overrides) {
    const mode = o.mode === "replace" ? "remplace" : "complète";
    console.log(`${o.rel} : ${mode} (${o.layer})${o.outdated ? " ; l'original a changé depuis la copie" : ""}`);
  }
}

export async function skillsEjectCommand(path: string): Promise<void> {
  const target = await ejectSkill(path);
  console.log(
    `Copie écrite : ${target}\nElle remplace le skill de SprintSaver (mode: replace). Retire cette ligne pour en faire un complément.`,
  );
}

export async function skillsApplyCommand(patch: string): Promise<void> {
  await applySkillPatch(patch);
  console.log(`Patch appliqué aux skills de ${paths.home()}.`);
}

// ---------------------------------------------------------------------------
// skill (mode d'emploi pour l'agent de l'utilisateur)
// ---------------------------------------------------------------------------

export function agentSkillPath(): string {
  return join(toolRoot(), "agent-skill", "sprintsaver", "SKILL.md");
}

/** Dossier des skills personnels de Claude Code (`$CLAUDE_CONFIG_DIR/skills`, défaut ~/.claude/skills). */
export function claudeSkillsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "skills");
}

export async function agentSkillCommand(opts: { install?: boolean }): Promise<void> {
  const content = readFileSync(agentSkillPath(), "utf8");
  if (!opts.install) {
    process.stdout.write(content);
    return;
  }
  const dir = join(claudeSkillsDir(), "sprintsaver");
  const target = join(dir, "SKILL.md");
  const updated = existsSync(target);
  await mkdir(dir, { recursive: true });
  await writeFile(target, content, "utf8");
  console.log(`Skill ${updated ? "mis à jour" : "installé"} : ${target}\nDemande maintenant à Claude Code de régler SprintSaver pour toi.`);
}
