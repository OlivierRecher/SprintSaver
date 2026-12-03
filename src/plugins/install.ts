/**
 * Gestion des plugins installés (ADR, amendement 9) : créer, lier un dossier de développement, installer depuis un
 * dépôt git (après avoir montré ce que le plugin lancera), retirer. Les plugins tournent avec les droits de
 * l'utilisateur, sans sandbox : l'installation montre donc chaque commande avant confirmation.
 */
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execa } from "execa";
import YAML from "yaml";
import { paths } from "../config/paths.js";
import { projectCommandEnv } from "../process-env.js";
import { MANIFEST_FILE, manifestTemplate, PluginIdSchema } from "./manifest.js";
import { loadPlugin, type LoadedPlugin, type PluginSet } from "./registry.js";

export class PluginError extends Error {}

export interface PluginOpsOptions {
  pluginsDir?: string;
}

const dirOf = (opts: PluginOpsOptions) => opts.pluginsDir ?? paths.plugins();

/** Crée le squelette d'un plugin (manifeste commenté et dossier skills/). Renvoie son dossier. */
export async function newPlugin(id: string, opts: PluginOpsOptions = {}): Promise<string> {
  const parsed = PluginIdSchema.safeParse(id);
  if (!parsed.success) throw new PluginError(`id invalide : ${parsed.error.issues[0]?.message ?? id}`);
  const dir = join(dirOf(opts), id);
  if (existsSync(dir)) throw new PluginError(`le plugin ${id} existe déjà (${dir})`);
  await mkdir(join(dir, "skills"), { recursive: true });
  await writeFile(join(dir, MANIFEST_FILE), manifestTemplate(id), "utf8");
  return dir;
}

/** Id déclaré par le manifeste d'un dossier, avant toute validation complète. */
function declaredId(dir: string): string {
  const file = join(dir, MANIFEST_FILE);
  if (!existsSync(file)) throw new PluginError(`${MANIFEST_FILE} absent de ${dir}`);
  const id = (YAML.parse(readFileSync(file, "utf8")) as { id?: unknown } | null)?.id;
  if (typeof id !== "string") throw new PluginError(`${MANIFEST_FILE} sans id dans ${dir}`);
  return id;
}

/** Lie un dossier (plugin en cours d'écriture) : les modifications s'appliquent sans réinstaller. */
export async function linkPlugin(source: string, opts: PluginOpsOptions = {}): Promise<LoadedPlugin> {
  const dir = resolve(source);
  const id = declaredId(dir);
  const plugin = validate(dir, id);
  const target = join(dirOf(opts), id);
  if (existsSync(target) || isLink(target)) throw new PluginError(`le plugin ${id} est déjà installé (${target})`);
  await mkdir(dirOf(opts), { recursive: true });
  await symlink(dir, target, "dir");
  return plugin;
}

export type Cloner = (url: string, into: string) => Promise<void>;

/**
 * Installe un plugin depuis un dépôt git : clone dans un dossier temporaire, validation, puis `confirm` reçoit le
 * résumé (commandes comprises) ; rien n'est installé sans son accord.
 */
export async function installPlugin(
  url: string,
  confirm: (summary: string) => Promise<boolean>,
  opts: PluginOpsOptions & { clone?: Cloner } = {},
): Promise<LoadedPlugin | null> {
  const root = dirOf(opts);
  await mkdir(root, { recursive: true });
  const tmp = await mkdtemp(join(root, ".installation-"));
  try {
    await (opts.clone ?? gitClone)(url, tmp);
    const id = declaredId(tmp);
    const plugin = validate(tmp, id);
    const target = join(root, id);
    if (existsSync(target) || isLink(target)) throw new PluginError(`le plugin ${id} est déjà installé : retire-le d'abord`);
    if (!(await confirm(describePlugin(plugin)))) return null;
    await rm(join(tmp, ".git"), { recursive: true, force: true });
    await rename(tmp, target);
    return { ...plugin, dir: target };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Retire un plugin : supprime le lien, ou le dossier après confirmation. */
export async function removePlugin(
  id: string,
  confirm: (message: string) => Promise<boolean>,
  opts: PluginOpsOptions = {},
): Promise<boolean> {
  // L'id devient un chemin supprimé récursivement : « .. » viserait ~/.sprintsaver entier.
  if (!PluginIdSchema.safeParse(id).success) throw new PluginError(`aucun plugin ${id} dans ${dirOf(opts)}`);
  const target = join(dirOf(opts), id);
  if (isLink(target)) {
    await unlink(target);
    return true;
  }
  if (!existsSync(target)) throw new PluginError(`aucun plugin ${id} dans ${dirOf(opts)}`);
  if (!(await confirm(`Supprimer ${target} et tout son contenu ?`))) return false;
  await rm(target, { recursive: true, force: true });
  return true;
}

/** Résumé d'un plugin : ce qu'il ajoute, et chaque commande qu'il lancera. */
export function describePlugin(p: LoadedPlugin): string {
  const m = p.manifest;
  const lines = [`${m.name && m.name !== p.id ? `${m.name} (${p.id})` : p.id} ${m.version}`];
  if (m.description) lines.push(`  ${m.description}`);
  lines.push(`  projets : ${m.projects?.join(", ") ?? "tous"}`);
  for (const c of m.checks) lines.push(`  check « ${c.name} » : ${c.run}`);
  for (const r of m.reviewers) lines.push(`  reviewer « ${r.name} » (${r.skill})`);
  for (const e of m.events) lines.push(`  sur ${e.on} : ${e.run}`);
  if (p.hasSkills) lines.push("  skills : dossier skills/");
  if (m.checks.length === 0 && m.reviewers.length === 0 && m.events.length === 0 && !p.hasSkills) lines.push("  (n'ajoute rien)");
  return lines.join("\n");
}

/** `plugin list` : plugins valides, puis ceux écartés avec leur erreur. */
export function renderPluginList(set: PluginSet): string {
  if (set.plugins.length === 0 && set.errors.length === 0) {
    return `Aucun plugin installé (${paths.plugins()}). Crée-en un avec \`sprintsaver plugin new <id>\`.`;
  }
  const out = set.plugins.map((p) => `${describePlugin(p)}\n  dossier : ${p.dir}`);
  for (const e of set.errors) out.push(`[écarté] ${e.entry} : ${e.message}`);
  return out.join("\n\n");
}

function validate(dir: string, id: string): LoadedPlugin {
  try {
    return loadPlugin(dir, id);
  } catch (err) {
    throw new PluginError(`plugin invalide : ${err instanceof Error ? err.message : String(err)}`);
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

async function gitClone(url: string, into: string): Promise<void> {
  const res = await execa("git", ["clone", "--depth", "1", "--", url, into], {
    reject: false,
    all: true,
    stdin: "ignore",
    extendEnv: false,
    env: projectCommandEnv(),
  });
  if (res.exitCode !== 0) throw new PluginError(`clone impossible : ${String(res.all ?? "").trim()}`);
}
