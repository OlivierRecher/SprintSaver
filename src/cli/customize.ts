/**
 * Commandes de personnalisation (ADR, amendement 9) : `config`, `plugin`, `skills` et `skill`.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { confirm } from "@inquirer/prompts";
import { loadConfig } from "../config/load.js";
import { paths, skillsDir, toolRoot } from "../config/paths.js";
import { configJsonSchema, defaultConfigYaml } from "../config/reference.js";
import { describePlugin, installPlugin, linkPlugin, newPlugin, removePlugin, renderPluginList } from "../plugins/install.js";
import { loadPlugins } from "../plugins/registry.js";
import { applySkillPatch, ejectSkill, listSkillOverrides } from "../plugins/user-skills.js";

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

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
