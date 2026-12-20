/**
 * Niveaux d'effort d'un ticket (ADR, amendement 13) : `low`, `medium`, `high`. Un niveau fixe, en un seul endroit,
 * ce que coûte le traitement d'un ticket : modèle et effort de raisonnement de chaque phase, étapes facultatives
 * (sessions de review, reviewers des plugins, captures, Chrome, rétro, vérification des précédents) et plafonds.
 *
 * `PHASE_SESSIONS` porte le modèle et l'effort de chaque phase aux trois niveaux, rangés par rôle (`PHASE_GROUPS`) :
 * Opus et xhigh là où l'erreur coûte cher pour peu de tours, Sonnet ou un effort moindre là où le travail est long
 * et vérifié en aval. `BUILTIN_EFFORT_LEVELS` les assemble avec les étapes et les plafonds ; `effort.levels` de la
 * config les surcharge clé par clé.
 *
 * Niveau d'un ticket : son option (`/saver effort`, `run --effort`), sinon `effort` du projet, sinon
 * `effort.default`. Les interrupteurs globaux (`screenshots.enabled`, `chrome.enabled`, `retro.enabled`) coupent une
 * étape à tous les niveaux.
 */
import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TicketOptions } from "../domain/commands.js";
import { AGENT_PHASES, OPUS, SONNET, type AgentPhase } from "./agent-phases.js";
import type { Config, ProjectConfig } from "./schema.js";

export const TICKET_EFFORTS = ["low", "medium", "high"] as const;
export type TicketEffort = (typeof TICKET_EFFORTS)[number];

/** Effort de raisonnement d'une session (option `effort` du SDK). */
export const SESSION_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly EffortLevel[];
export type SessionEffort = (typeof SESSION_EFFORTS)[number];

export interface PhaseSession {
  model: string;
  effort: SessionEffort;
}

export interface EffortSteps {
  /** Sessions de review générale indépendantes à chaque passe de review (au moins 1). */
  reviewSessions: number;
  /** Reviewers des plugins (ADR, amendement 9). */
  pluginReviewers: boolean;
  /** Captures avant/après dans la MR (amendement 3), si `screenshots.enabled`. */
  screenshots: boolean;
  /** Claude in Chrome pour les phases de `chrome.phases` (amendement 4), si `chrome.enabled`. */
  chrome: boolean;
  /** Rétro de fin de ticket (§ 10), si `retro.enabled`. */
  retro: boolean;
  /** Vérification ciblée des précédents dont l'analyse doute (amendement 14) ; sinon ils restent du contexte. */
  precedentCheck: boolean;
}

export interface EffortLimits {
  testFix: number;
  review: number;
  ci: number;
  maxDurationMin: number;
  maxTurnsPerSession: number;
}

export interface EffortLevelSettings {
  phases: Record<AgentPhase, PhaseSession>;
  steps: EffortSteps;
  limits: EffortLimits;
}

/** Réglages effectifs d'un ticket : son niveau et ce qu'il fixe. */
export interface EffortProfile extends EffortLevelSettings {
  level: TicketEffort;
}

const s = (model: string, effort: SessionEffort): PhaseSession => ({ model, effort });

/**
 * Rôle d'une phase, qui décide de ce qu'elle mérite. Deux questions : son erreur est-elle rattrapée en aval
 * (tests, review, CI) ? Consomme-t-elle beaucoup de tours (le coût d'un modèle fort et de la réflexion s'y
 * multiplie) ? Chaque phase apparaît dans un seul groupe ; `sprintsaver config effort` les affiche ainsi.
 */
export const PHASE_GROUPS: readonly { label: string; why: string; phases: readonly AgentPhase[] }[] = [
  {
    label: "Jugement",
    why: "sessions courtes dont l'erreur se propage ou que rien ne rattrape : Opus à tous les niveaux, xhigh dès medium",
    phases: ["analyse", "precedent-check", "review", "verify-criteria"],
  },
  {
    label: "Code",
    why: "sessions longues, vérifiées ensuite par les tests et la review : Sonnet suffit en low, xhigh réservé à high ; les tests, cadrés par l'analyse, un cran en dessous",
    phases: ["write-tests", "implement", "rework"],
  },
  {
    label: "Corrections",
    why: "guidées par un échec précis : Sonnet en low ; tests rouges et findings sur Sonnet jusqu'à medium, CI et conflits sur Opus dès medium",
    phases: ["test-fix", "review-fix", "ci-fix", "rebase-fix"],
  },
  {
    label: "Rédaction et outils",
    why: "écrire, piloter le navigateur, résumer : Sonnet à tous les niveaux",
    phases: ["mr-writeup", "ui-captures", "retro"],
  },
];

/** Session de chaque phase aux niveaux low, medium et high. */
const PHASE_SESSIONS: Record<AgentPhase, readonly [low: PhaseSession, medium: PhaseSession, high: PhaseSession]> = {
  // Jugement. L'analyse fixe le plan et les critères de tout le ticket ; la review est la dernière barrière avant
  // l'humain (en low, Opus relit le code écrit par Sonnet) ; la vérification décide des cases cochées.
  analyse: [s(OPUS, "medium"), s(OPUS, "xhigh"), s(OPUS, "xhigh")],
  // La vérification d'un précédent douteux décide si sa solution guide tout le code (étape coupée en low).
  "precedent-check": [s(OPUS, "medium"), s(OPUS, "xhigh"), s(OPUS, "xhigh")],
  review: [s(OPUS, "high"), s(OPUS, "xhigh"), s(OPUS, "xhigh")],
  "verify-criteria": [s(OPUS, "high"), s(OPUS, "xhigh"), s(OPUS, "xhigh")],
  // Code. L'essentiel des tours d'un ticket : c'est là que low économise et que high met xhigh. Les tests suivent la
  // consigne de test que l'analyse a écrite pour chaque critère : un cran sous le code.
  "write-tests": [s(SONNET, "medium"), s(OPUS, "medium"), s(OPUS, "high")],
  implement: [s(SONNET, "high"), s(OPUS, "high"), s(OPUS, "xhigh")],
  rework: [s(SONNET, "high"), s(OPUS, "high"), s(OPUS, "xhigh")],
  // Corrections. Le test rouge ou le finding dit quoi corriger, et le correctif repasse par les tests et la review :
  // Sonnet suffit jusqu'à medium. La CI (vert en local, rouge sur le runner) et les conflits de rebase (intention des
  // deux côtés) demandent un vrai diagnostic : Opus dès medium.
  "test-fix": [s(SONNET, "medium"), s(SONNET, "high"), s(OPUS, "medium")],
  "review-fix": [s(SONNET, "medium"), s(SONNET, "high"), s(OPUS, "medium")],
  "ci-fix": [s(SONNET, "medium"), s(OPUS, "medium"), s(OPUS, "high")],
  "rebase-fix": [s(SONNET, "medium"), s(OPUS, "medium"), s(OPUS, "high")],
  // Rédaction et outils. Le relecteur humain relit la MR et le patch de rétro ; les captures demandent de la
  // persévérance (lancer l'application), pas un raisonnement profond.
  "mr-writeup": [s(SONNET, "low"), s(SONNET, "medium"), s(SONNET, "high")],
  "ui-captures": [s(SONNET, "medium"), s(SONNET, "high"), s(SONNET, "high")],
  retro: [s(SONNET, "low"), s(SONNET, "medium"), s(SONNET, "high")],
};

const sessionsAt = (i: 0 | 1 | 2): Record<AgentPhase, PhaseSession> =>
  Object.fromEntries(AGENT_PHASES.map((p) => [p, PHASE_SESSIONS[p][i]])) as Record<AgentPhase, PhaseSession>;

/** Valeurs de l'outil pour chaque niveau. `sprintsaver config effort` affiche les valeurs effectives. */
export const BUILTIN_EFFORT_LEVELS: Readonly<Record<TicketEffort, EffortLevelSettings>> = {
  low: {
    phases: sessionsAt(0),
    steps: { reviewSessions: 1, pluginReviewers: false, screenshots: false, chrome: false, retro: false, precedentCheck: false },
    limits: { testFix: 3, review: 2, ci: 2, maxDurationMin: 90, maxTurnsPerSession: 100 },
  },
  medium: {
    phases: sessionsAt(1),
    steps: { reviewSessions: 1, pluginReviewers: true, screenshots: true, chrome: true, retro: true, precedentCheck: true },
    limits: { testFix: 5, review: 3, ci: 3, maxDurationMin: 180, maxTurnsPerSession: 150 },
  },
  high: {
    phases: sessionsAt(2),
    steps: { reviewSessions: 2, pluginReviewers: true, screenshots: true, chrome: true, retro: true, precedentCheck: true },
    limits: { testFix: 8, review: 5, ci: 4, maxDurationMin: 300, maxTurnsPerSession: 250 },
  },
};

const positive = () => z.number().int().positive().optional();

const PhaseSessionOverride = z.object({
  model: z.string().min(1).optional().describe("Modèle de la session, ex. claude-opus-5-5."),
  effort: z.enum(SESSION_EFFORTS).optional().describe("Effort de raisonnement : low, medium, high, xhigh ou max."),
});

const LevelOverride = z.object({
  phases: z
    .partialRecord(z.enum(AGENT_PHASES), PhaseSessionOverride)
    .optional()
    .describe("Par phase : model et effort, ex. review: { model: claude-opus-5-5, effort: xhigh }."),
  steps: z
    .object({
      reviewSessions: z.number().int().min(1).max(5).optional().describe("Sessions de review indépendantes par passe de review."),
      pluginReviewers: z.boolean().optional().describe("Reviewers des plugins."),
      screenshots: z.boolean().optional().describe("Captures avant/après (si screenshots.enabled)."),
      chrome: z.boolean().optional().describe("Claude in Chrome (si chrome.enabled)."),
      retro: z.boolean().optional().describe("Rétro de fin de ticket (si retro.enabled)."),
      precedentCheck: z.boolean().optional().describe("Vérification ciblée des précédents dont l'analyse doute."),
    })
    .optional()
    .describe("Étapes facultatives."),
  limits: z
    .object({
      testFix: positive().describe("Corrections après tests rouges, avant blocage."),
      review: positive().describe("Corrections après review, avant blocage."),
      ci: positive().describe("Corrections après CI rouge, avant blocage."),
      maxDurationMin: positive().describe("Temps de traitement actif maximal d'un ticket."),
      maxTurnsPerSession: positive().describe("Tours maximum d'une session Claude."),
    })
    .optional()
    .describe("Plafonds : au-delà, le ticket passe « bloqué »."),
});
export type EffortLevelOverride = z.infer<typeof LevelOverride>;

export const EffortConfigSchema = z
  .object({
    default: z.enum(TICKET_EFFORTS).default("medium").describe("Niveau des tickets sans choix explicite : low, medium ou high."),
    levels: z
      .partialRecord(z.enum(TICKET_EFFORTS), LevelOverride)
      .default({})
      .describe("Surcharges des niveaux de l'outil, clé par clé. Valeurs effectives : `sprintsaver config effort`."),
  })
  .default({ default: "medium", levels: {} });

/** Options du ticket qui comptent pour ses sessions. */
type EffortOptions = Pick<TicketOptions, "effort" | "opus" | "noChrome">;

/** Niveau d'un ticket : son option, sinon celui du projet, sinon celui de la config. */
export function ticketEffort(
  config: Pick<Config, "effort">,
  project: Pick<ProjectConfig, "effort">,
  options?: EffortOptions,
): TicketEffort {
  return options?.effort ?? project.effort ?? config.effort.default;
}

/** Réglages d'un niveau : ceux de l'outil, surchargés par `effort.levels.<niveau>`. */
export function effortLevelSettings(config: Pick<Config, "effort">, level: TicketEffort): EffortLevelSettings {
  const base = BUILTIN_EFFORT_LEVELS[level];
  const over = config.effort.levels[level];
  if (!over) return base;
  const phases = Object.fromEntries(AGENT_PHASES.map((p) => [p, { ...base.phases[p], ...over.phases?.[p] }])) as Record<
    AgentPhase,
    PhaseSession
  >;
  return {
    phases,
    steps: { ...base.steps, ...over.steps },
    limits: { ...base.limits, ...over.limits },
  };
}

export function effortProfile(
  config: Pick<Config, "effort">,
  project: Pick<ProjectConfig, "effort">,
  options?: EffortOptions,
): EffortProfile {
  const level = ticketEffort(config, project, options);
  return { level, ...effortLevelSettings(config, level) };
}

export interface SessionSettings {
  model: string;
  effort: SessionEffort;
  /** La session pilote Chrome (`--chrome`) ; sinon `--no-chrome`. */
  chrome: boolean;
  maxTurns: number;
}

/**
 * Réglages de la session d'une phase : ceux du niveau, puis les interrupteurs globaux (`chrome.enabled`,
 * `chrome.phases`) et les options du ticket (`opus` : Opus pour toutes les phases ; `no-chrome`).
 */
export function sessionSettings(
  config: Pick<Config, "chrome">,
  profile: EffortLevelSettings,
  phase: AgentPhase,
  options?: EffortOptions,
): SessionSettings {
  const p = profile.phases[phase];
  return {
    model: options?.opus ? OPUS : p.model,
    effort: p.effort,
    chrome: config.chrome.enabled && config.chrome.phases.includes(phase) && profile.steps.chrome && options?.noChrome !== true,
    maxTurns: profile.limits.maxTurnsPerSession,
  };
}

/** Plafonds qui étaient dans `limits` avant les niveaux. */
const LEGACY_LIMIT_KEYS = ["testFix", "review", "ci", "maxDurationMin", "maxTurnsPerSession"] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Avant les niveaux, les modèles des phases (`models.<phase>`) et les plafonds d'itérations (`limits.testFix`…)
 * étaient globaux. Ils deviennent des surcharges du niveau `medium`, le niveau par défaut ; une valeur égale à celle de
 * `medium` (la config écrite par `init` les recopiait toutes) est simplement retirée. Une surcharge déjà présente
 * dans `effort.levels.medium` l'emporte. Sans ancienne clé, l'objet est rendu tel quel.
 */
export function migrateLegacyEffort(raw: Obj): Obj {
  const models = isObj(raw.models) ? raw.models : {};
  const limits = isObj(raw.limits) ? raw.limits : {};
  const phaseModels = Object.entries(models).filter(([k]) => (AGENT_PHASES as readonly string[]).includes(k));
  const legacyLimits = LEGACY_LIMIT_KEYS.filter((k) => k in limits);
  if (phaseModels.length === 0 && legacyLimits.length === 0) return raw;

  const builtin = BUILTIN_EFFORT_LEVELS.medium;
  const effort = isObj(raw.effort) ? raw.effort : {};
  const levels = isObj(effort.levels) ? effort.levels : {};
  const medium: Obj = isObj(levels.medium) ? { ...levels.medium } : {};

  const phases: Obj = isObj(medium.phases) ? { ...medium.phases } : {};
  for (const [phase, model] of phaseModels) {
    const current = isObj(phases[phase]) ? phases[phase] : {};
    if (model !== builtin.phases[phase as AgentPhase].model && !("model" in current)) phases[phase] = { ...current, model };
  }
  if (Object.keys(phases).length > 0) medium.phases = phases;

  const mediumLimits: Obj = isObj(medium.limits) ? { ...medium.limits } : {};
  for (const k of legacyLimits) {
    if (limits[k] !== builtin.limits[k] && !(k in mediumLimits)) mediumLimits[k] = limits[k];
  }
  if (Object.keys(mediumLimits).length > 0) medium.limits = mediumLimits;

  const out: Obj = { ...raw };
  if (isObj(raw.models)) out.models = Object.fromEntries(Object.entries(models).filter(([k]) => !phaseModels.some(([p]) => p === k)));
  if (isObj(raw.limits)) out.limits = Object.fromEntries(Object.entries(limits).filter(([k]) => !(legacyLimits as string[]).includes(k)));
  if (Object.keys(medium).length > 0) out.effort = { ...effort, levels: { ...levels, medium } };
  return out;
}
