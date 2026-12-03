/**
 * Plugins installés dans `~/.sprintsaver/plugins/` (ADR, amendement 9), lus au démarrage. Un plugin invalide est
 * écarté avec son erreur (`plugin list`, `doctor`) : il ne fait jamais échouer le traitement d'un ticket.
 *
 * Lecture synchrone : quelques petits fichiers, lus une fois, depuis le point de composition (`app.ts`).
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import YAML from "yaml";
import type { PluginCheck, PluginReviewer, TicketEventName } from "../contracts.js";
import { paths, skillsDir } from "../config/paths.js";
import { stripFrontmatter } from "../agent/skills.js";
import { MANIFEST_FILE, PluginManifestSchema, USER_PLUGIN_ID, type PluginManifest } from "./manifest.js";

export interface LoadedPlugin {
  id: string;
  /** Dossier du plugin (cible du lien pour un plugin lié). */
  dir: string;
  manifest: PluginManifest;
  /** Le plugin a un dossier `skills/`. */
  hasSkills: boolean;
  reviewers: PluginReviewer[];
}

export interface PluginLoadError {
  /** Nom de l'entrée dans `plugins/`. */
  entry: string;
  message: string;
}

/** Une couche de skills : l'outil, un plugin, puis l'utilisateur. */
export interface SkillLayer {
  /** "" pour l'outil, sinon l'id du plugin (ou "user"). */
  name: string;
  root: string;
}

export interface EventHook {
  plugin: string;
  dir: string;
  run: string;
}

export interface PluginSet {
  plugins: LoadedPlugin[];
  errors: PluginLoadError[];
  /** Couches de skills d'un projet, dans l'ordre d'application. */
  skillLayers(project: string): SkillLayer[];
  checks(project: string): PluginCheck[];
  reviewers(project: string): PluginReviewer[];
  hooks(project: string, event: TicketEventName): EventHook[];
}

export interface LoadPluginsOptions {
  pluginsDir?: string;
  toolSkillsDir?: string;
  userSkillsDir?: string;
}

export function loadPlugins(opts: LoadPluginsOptions = {}): PluginSet {
  const pluginsDir = opts.pluginsDir ?? paths.plugins();
  const toolSkills = opts.toolSkillsDir ?? skillsDir();
  const userSkills = opts.userSkillsDir ?? paths.userSkills();
  const plugins: LoadedPlugin[] = [];
  const errors: PluginLoadError[] = [];

  for (const entry of listEntries(pluginsDir)) {
    try {
      plugins.push(loadPlugin(join(pluginsDir, entry), entry));
    } catch (err) {
      errors.push({ entry, message: err instanceof Error ? err.message : String(err) });
    }
  }
  plugins.sort((a, b) => a.id.localeCompare(b.id));

  const applies = (p: LoadedPlugin, project: string) => !p.manifest.projects || p.manifest.projects.includes(project);
  const active = (project: string) => plugins.filter((p) => applies(p, project));

  return {
    plugins,
    errors,
    skillLayers: (project) => [
      { name: "", root: toolSkills },
      ...active(project)
        .filter((p) => p.hasSkills)
        .map((p) => ({ name: p.id, root: join(p.dir, "skills") })),
      ...(existsSync(userSkills) ? [{ name: USER_PLUGIN_ID, root: userSkills }] : []),
    ],
    checks: (project) => active(project).flatMap((p) => p.manifest.checks.map((c) => ({ plugin: p.id, ...c }))),
    reviewers: (project) => active(project).flatMap((p) => p.reviewers),
    hooks: (project, event) =>
      active(project).flatMap((p) =>
        p.manifest.events.filter((e) => e.on === event).map((e) => ({ plugin: p.id, dir: p.dir, run: e.run })),
      ),
  };
}

/** Lit et valide un plugin. Lève avec un message lisible si le plugin est inutilisable. */
export function loadPlugin(path: string, entry: string): LoadedPlugin {
  let dir: string;
  try {
    dir = realpathSync(path);
  } catch {
    throw new Error("lien vers un dossier qui n'existe plus");
  }
  const manifestPath = join(dir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) throw new Error(`${MANIFEST_FILE} absent`);
  let raw: unknown;
  try {
    raw = YAML.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw new Error(`${MANIFEST_FILE} illisible : ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = PluginManifestSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => `${i.path.join(".") || "(racine)"} : ${i.message}`).join(" ; "));
  }
  const manifest = parsed.data;
  if (manifest.id !== entry) throw new Error(`l'id « ${manifest.id} » doit être le nom du dossier (« ${entry} »)`);

  const reviewers = manifest.reviewers.map((r) => {
    const file = resolve(dir, r.skill);
    if (!file.startsWith(dir + sep) || !existsSync(file)) throw new Error(`reviewer « ${r.name} » : skill introuvable (${r.skill})`);
    return { plugin: manifest.id, name: r.name, skill: stripFrontmatter(readFileSync(file, "utf8")) };
  });
  return { id: manifest.id, dir, manifest, hasSkills: hasEntries(join(dir, "skills")), reviewers };
}

function listEntries(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => !name.startsWith("."))
      .filter((name) => isDir(join(dir, name)) || isLink(join(dir, name)))
      .sort();
  } catch {
    return [];
  }
}

/** Dossier existant et non vide (un `skills/` vide, laissé par `plugin new`, n'ajoute rien). */
function hasEntries(path: string): boolean {
  try {
    return isDir(path) && readdirSync(path).some((name) => !name.startsWith("."));
  } catch {
    return false;
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
