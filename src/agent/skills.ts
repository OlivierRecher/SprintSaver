/**
 * Sélection déterministe des skills injectés dans le prompt système d'une session (ADR § 9).
 *
 * Ordre : phase (obligatoire) → outil navigateur (phases qui pilotent Chrome) → type de ticket (phases
 * d'ingénierie) → projet → skills ajoutés (reviewer de plugin) → conventions du dépôt cible.
 *
 * Chaque skill est cherché dans toutes les couches (outil, plugins, utilisateur ; ADR, amendement 9). Un fichier
 * s'ajoute à ceux des couches précédentes, ou les remplace avec `mode: replace` dans son frontmatter.
 * Aucune trace d'un ticket passé n'est injectée ici (ADR § 10).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import YAML from "yaml";
import type { ExtraSkill } from "../contracts.js";
import type { AgentPhase, ProjectConfig, TicketType } from "../config/schema.js";
import type { SkillLayer } from "../plugins/registry.js";
import { skillsDir } from "../config/paths.js";

/** Phases qui reçoivent le skill de type (bug / feature). */
export const TYPE_SKILL_PHASES: ReadonlySet<AgentPhase> = new Set<AgentPhase>([
  "analyse",
  "write-tests",
  "implement",
  "review",
  "verify-criteria",
]);

export interface SkillContextInput {
  phase: AgentPhase;
  ticketType: TicketType;
  /** Skills de type à charger à la place de `ticketType` (type pas encore tranché : les deux). */
  typeSkills?: TicketType[];
  project: ProjectConfig;
  worktreePath: string;
  /** Couches de skills (outil, plugins, utilisateur), dans l'ordre d'application. Prioritaire sur `skillsRoot`. */
  layers?: SkillLayer[];
  /** Une seule couche : les skills de l'outil. Défaut : skillsDir(). */
  skillsRoot?: string;
  /** La session pilote Chrome (Claude in Chrome) : ajoute le skill `tools/chrome`. */
  browser?: boolean;
  /** Skills ajoutés après le skill projet (angle d'un reviewer de plugin). */
  extraSkills?: ExtraSkill[];
}

export interface SkillContext {
  /** Texte à ajouter au prompt système. */
  text: string;
  /** Identifiants des blocs chargés, dans l'ordre (ex. "phases/analyse", "repo:CLAUDE.md"). */
  loaded: string[];
}

/** Retire un frontmatter YAML (`---` ... `---`) en tête de fichier. */
export function stripFrontmatter(content: string): string {
  const text = content.replace(/^﻿/, "");
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return (match ? text.slice(match[0].length) : text).trim();
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Mode d'un fichier de skill d'une couche : `replace` (frontmatter) ou ajout. */
export function skillMode(content: string): "replace" | "append" {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return "append";
  try {
    const meta = YAML.parse(match[1] ?? "") as { mode?: unknown } | null;
    return meta?.mode === "replace" ? "replace" : "append";
  } catch {
    return "append";
  }
}

interface ResolvedSkill {
  text: string;
  /** Identifiants des fichiers retenus (ex. "phases/review", "phases/review@acme.qualite"). */
  ids: string[];
}

/** Un skill (`rel`, ex. "phases/review/SKILL.md") à travers les couches, ou null s'il n'existe nulle part. */
export async function resolveSkill(layers: SkillLayer[], rel: string, id: string): Promise<ResolvedSkill | null> {
  let parts: string[] = [];
  let ids: string[] = [];
  for (const layer of layers) {
    const content = await readIfExists(join(layer.root, rel));
    if (content === null) continue;
    const layerId = layer.name === "" ? id : `${id}@${layer.name}`;
    const body = stripFrontmatter(content);
    if (skillMode(content) === "replace") {
      parts = [body];
      ids = [layerId];
    } else {
      parts.push(body);
      ids.push(layerId);
    }
  }
  return ids.length === 0 ? null : { text: parts.filter((p) => p !== "").join("\n\n"), ids };
}

export async function buildSkillContext(input: SkillContextInput): Promise<SkillContext> {
  const layers = input.layers ?? [{ name: "", root: input.skillsRoot ?? skillsDir() }];
  const blocks: string[] = [];
  const loaded: string[] = [];
  const add = (title: string, skill: ResolvedSkill) => {
    blocks.push(`# ${title}\n\n${skill.text}`);
    loaded.push(...skill.ids);
  };

  // 1. Skill de phase : obligatoire.
  const phase = await resolveSkill(layers, join("phases", input.phase, "SKILL.md"), `phases/${input.phase}`);
  if (phase === null) {
    throw new Error(`Skill de phase introuvable pour "${input.phase}" : ${join(layers[0]?.root ?? "", "phases", input.phase, "SKILL.md")}`);
  }
  add(`Skill de phase : ${input.phase}`, phase);

  // 1 bis. Mode d'emploi du navigateur, quand la session a les outils Claude in Chrome.
  if (input.browser) {
    const chrome = await resolveSkill(layers, join("tools", "chrome", "SKILL.md"), "tools/chrome");
    if (chrome === null) throw new Error(`Skill du navigateur introuvable : ${join(layers[0]?.root ?? "", "tools", "chrome", "SKILL.md")}`);
    add("Skill d'outil : navigateur (Claude in Chrome)", chrome);
  }

  // 2. Skill de type, pour les phases d'ingénierie.
  // Type pas encore tranché (analyse sans label) : les deux skills, pour profiter aussi de la recherche
  // de précédents du skill `bug`.
  if (TYPE_SKILL_PHASES.has(input.phase)) {
    const types = input.typeSkills && input.typeSkills.length > 0 ? [...new Set(input.typeSkills)] : [input.ticketType];
    for (const type of types) {
      const skill = await resolveSkill(layers, join("types", type, "SKILL.md"), `types/${type}`);
      if (skill !== null) add(`Skill de type de ticket : ${type}`, skill);
    }
  }

  // 3. Connaissances propres au projet.
  const project = await resolveSkill(layers, join("projects", `${input.project.name}.md`), `projects/${input.project.name}`);
  if (project !== null) add(`Connaissances du projet : ${input.project.name}`, project);

  // 3 bis. Skills ajoutés par l'orchestrateur (angle d'un reviewer de plugin).
  for (const extra of input.extraSkills ?? []) {
    blocks.push(`# ${extra.title}\n\n${extra.text.trim()}`);
    loaded.push(extra.id);
  }

  // 4. Conventions du dépôt cible (CLAUDE.md, à défaut AGENTS.md).
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    const content = await readIfExists(join(input.worktreePath, name));
    if (content !== null) {
      blocks.push(`# Conventions du dépôt cible (${name})\n\n${content.trim()}`);
      loaded.push(`repo:${name}`);
      break;
    }
  }

  return { text: blocks.join("\n\n---\n\n"), loaded };
}
