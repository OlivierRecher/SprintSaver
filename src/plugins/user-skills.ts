/**
 * Skills de l'utilisateur et des plugins par-dessus ceux de l'outil (ADR, amendement 9) : copie d'un skill pour
 * l'adapter (`skills eject`), application d'un patch de rétro (`skills apply`), liste des remplacements et
 * détection d'un skill de l'outil modifié depuis sa copie.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { execa } from "execa";
import YAML from "yaml";
import { skillMode, stripFrontmatter } from "../agent/skills.js";
import { paths, skillsDir } from "../config/paths.js";
import { projectCommandEnv, withGitCeiling } from "../process-env.js";
import { toolVersion } from "../version.js";
import { USER_PLUGIN_ID } from "./manifest.js";
import type { PluginSet } from "./registry.js";

export class SkillError extends Error {}

/** "phases/review" → "phases/review/SKILL.md" ; "projects/_template.md" inchangé. Refuse ce qui sort de skills/. */
export function normalizeSkillPath(input: string): string {
  const clean = normalize(input.trim().replace(/^skills\//, "")).replace(/\/+$/, "");
  if (clean === "" || clean.startsWith("..") || clean.startsWith(sep)) throw new SkillError(`chemin de skill invalide : ${input}`);
  return clean.endsWith(".md") ? clean : join(clean, "SKILL.md");
}

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function frontmatter(content: string): Record<string, unknown> {
  const match = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return {};
  try {
    const meta = YAML.parse(match[1] ?? "") as unknown;
    return meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Contenu de la copie : frontmatter d'origine, `mode: replace` et l'empreinte de l'original. */
export function ejectedContent(original: string, version: string): string {
  const meta = { ...frontmatter(original), mode: "replace", ejectedFrom: version, ejectedSha256: sha256(original) };
  return `---\n${YAML.stringify(meta)}---\n\n${stripFrontmatter(original)}\n`;
}

/** Copie un skill de l'outil dans les skills de l'utilisateur, pour l'adapter. Renvoie le chemin écrit. */
export async function ejectSkill(input: string, opts: { toolSkillsDir?: string; userSkillsDir?: string } = {}): Promise<string> {
  const rel = normalizeSkillPath(input);
  const source = join(opts.toolSkillsDir ?? skillsDir(), rel);
  if (!existsSync(source)) throw new SkillError(`skill introuvable dans SprintSaver : ${rel}`);
  const target = join(opts.userSkillsDir ?? paths.userSkills(), rel);
  if (existsSync(target)) throw new SkillError(`${target} existe déjà : modifie-le directement`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, ejectedContent(readFileSync(source, "utf8"), toolVersion()), "utf8");
  return target;
}

/** Applique un patch de rétro ou de recette de lancement aux skills de l'utilisateur (`git apply`). */
export async function applySkillPatch(input: string, home = paths.home()): Promise<void> {
  // git apply tourne dans `home` : un chemin relatif se lit depuis le dossier de l'utilisateur.
  const patchFile = resolve(input);
  if (!existsSync(patchFile)) throw new SkillError(`patch introuvable : ${input}`);
  await mkdir(home, { recursive: true });
  const env = withGitCeiling(projectCommandEnv(), dirname(resolve(home)));
  const opts = { cwd: home, reject: false, all: true, stdin: "ignore", extendEnv: false, env } as const;
  const check = await execa("git", ["apply", "--check", patchFile], opts);
  if (check.exitCode !== 0) throw new SkillError(`patch inapplicable sur ${home} : ${String(check.all ?? "").trim()}`);
  const res = await execa("git", ["apply", patchFile], opts);
  if (res.exitCode !== 0) throw new SkillError(`échec de git apply : ${String(res.all ?? "").trim()}`);
}

export interface SkillOverride {
  /** Plugin qui apporte le fichier, ou "user". */
  layer: string;
  /** Chemin relatif à skills/ (ex. "phases/review/SKILL.md"). */
  rel: string;
  mode: "replace" | "append";
  /** Copie (`skills eject`) dont l'original a changé depuis dans SprintSaver. */
  outdated: boolean;
}

/** Fichiers de skills apportés par les plugins et l'utilisateur, par couche. */
export function listSkillOverrides(set: PluginSet, opts: { toolSkillsDir?: string; userSkillsDir?: string } = {}): SkillOverride[] {
  const tool = opts.toolSkillsDir ?? skillsDir();
  const layers = [
    ...set.plugins.filter((p) => p.hasSkills).map((p) => ({ name: p.id, root: join(p.dir, "skills") })),
    { name: USER_PLUGIN_ID, root: opts.userSkillsDir ?? paths.userSkills() },
  ];
  const out: SkillOverride[] = [];
  for (const layer of layers) {
    for (const rel of markdownFiles(layer.root)) {
      const content = readFileSync(join(layer.root, rel), "utf8");
      const expected = frontmatter(content).ejectedSha256;
      const toolFile = join(tool, rel);
      const outdated = typeof expected === "string" && existsSync(toolFile) && sha256(readFileSync(toolFile, "utf8")) !== expected;
      out.push({ layer: layer.name, rel, mode: skillMode(content), outdated });
    }
  }
  return out;
}

function markdownFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      if (name.startsWith(".")) continue;
      const path = join(dir, name);
      let isDir: boolean;
      try {
        isDir = statSync(path).isDirectory();
      } catch {
        continue; // lien cassé ou entrée illisible
      }
      if (isDir) walk(path);
      else if (name.endsWith(".md")) out.push(relative(root, path));
    }
  };
  walk(root);
  return out;
}
