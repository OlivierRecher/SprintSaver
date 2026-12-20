/**
 * Commandes `/saver` écrites en commentaire d'un ticket ou d'une MR (ADR, amendement 8).
 *
 * Une commande occupe le début d'une ligne. Les lignes dans un bloc de code, dans une citation ou au milieu
 * d'une phrase ne comptent pas : les commentaires de l'outil citent ses commandes en code en ligne sans
 * les déclencher.
 */
import type { TicketEffort } from "../config/effort.js";
import { SIGNATURE } from "./comments.js";
import { GITLAB_TERMS, type ForgeTerms } from "./forge-terms.js";

export const COMMAND_PREFIX = "/saver";

/** Phase de reprise de `retry <phase>`. */
export const RETRY_PHASES = ["analyse", "tests", "code", "review", "ci"] as const;
export type RetryPhase = (typeof RETRY_PHASES)[number];

const PHASE_ALIASES: Record<string, RetryPhase> = {
  analyse: "analyse",
  analyser: "analyse",
  analysis: "analyse",
  tests: "tests",
  test: "tests",
  code: "code",
  implement: "code",
  implementation: "code",
  implémentation: "code",
  review: "review",
  relecture: "review",
  ci: "ci",
};

/** Options valables pour un ticket (`plan`, `effort`, `opus`, `budget`, `no-chrome`). */
export interface TicketOptions {
  /** Pause après l'analyse : le plan est publié et `go` lance la suite. */
  plan?: boolean;
  /** Niveau d'effort de ce ticket (ADR, amendement 13), prioritaire sur ceux du projet et de la config. */
  effort?: TicketEffort;
  /** Opus pour toutes les phases, y compris celles qui tournent sur Sonnet par défaut. */
  opus?: boolean;
  /** Durée maximale de traitement de ce ticket, en minutes (remplace `limits.maxDurationMin`). */
  budgetMin?: number;
  /** Aucune session de ce ticket ne pilote Chrome. */
  noChrome?: boolean;
}

export type Command =
  | { name: "retry"; from?: RetryPhase; guidance?: string }
  | { name: "skip"; what: "ci" | "review" }
  | { name: "stop" }
  | { name: "abort" }
  | { name: "status" }
  | { name: "help" }
  | { name: "next" }
  | { name: "restart"; confirmed: boolean }
  | { name: "go"; guidance?: string }
  | { name: "fix"; guidance?: string }
  | { name: "plan" }
  | { name: "effort"; level: TicketEffort }
  | { name: "opus" }
  | { name: "budget"; minutes: number }
  | { name: "no-chrome" };

/** Une ligne `/saver …` : commande reconnue, ou erreur d'écriture à signaler à l'auteur. */
export type ParsedCommand = { ok: true; command: Command; raw: string } | { ok: false; error: string; raw: string };

/** Options portées par une commande, ou null si ce n'en est pas une. */
export function optionOf(command: Command): TicketOptions | null {
  switch (command.name) {
    case "plan":
      return { plan: true };
    case "effort":
      return { effort: command.level };
    case "opus":
      return { opus: true };
    case "budget":
      return { budgetMin: command.minutes };
    case "no-chrome":
      return { noChrome: true };
    default:
      return null;
  }
}

/** « 4h », « 90m », « 2 » (heures) → minutes ; null si illisible ou nul. */
export function parseBudget(text: string): number | null {
  const m = /^(\d+(?:[.,]\d+)?)\s*(h|heures?|m|min|minutes?)?$/i.exec(text.trim());
  if (!m?.[1]) return null;
  const value = Number(m[1].replace(",", "."));
  const unit = (m[2] ?? "h").toLowerCase();
  const minutes = Math.round(unit.startsWith("m") ? value : value * 60);
  return minutes > 0 ? minutes : null;
}

const EFFORT_ALIASES: Record<string, TicketEffort> = {
  low: "low",
  faible: "low",
  bas: "low",
  medium: "medium",
  moyen: "medium",
  normal: "medium",
  high: "high",
  élevé: "high",
  eleve: "high",
  haut: "high",
};

const COMMAND_LINE = /^\s{0,3}\/saver(?:\s+(.*))?$/i;

/** Lignes hors blocs de code, avec leur suite (le texte libre d'une consigne peut courir sur plusieurs lignes). */
function commandBlocks(body: string): { head: string; rest: string[] }[] {
  const blocks: { head: string; rest: string[] }[] = [];
  let fence: string | null = null;
  let current: { head: string; rest: string[] } | null = null;
  for (const line of body.split(/\r?\n/)) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1][0] as string;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      current = null;
      continue;
    }
    if (fence !== null) continue;
    const m = COMMAND_LINE.exec(line);
    if (m) {
      current = { head: (m[1] ?? "").trim(), rest: [] };
      blocks.push(current);
    } else if (line.trim() === "") {
      // Une ligne vide termine la consigne.
      current = null;
    } else if (current && !line.trimStart().startsWith(">")) {
      current.rest.push(line);
    }
  }
  return blocks;
}

function guidanceOf(text: string, rest: string[]): string | undefined {
  const all = [text, ...rest].join("\n").trim();
  return all === "" ? undefined : all;
}

function parseOne(head: string, rest: string[], raw: string): ParsedCommand {
  const [word = "", ...tail] = head.split(/\s+/);
  const name = word.toLowerCase();
  const args = tail.join(" ");
  const ok = (command: Command): ParsedCommand => ({ ok: true, command, raw });
  const bad = (error: string): ParsedCommand => ({ ok: false, error, raw });
  switch (name) {
    case "":
    case "help":
    case "aide":
      return ok({ name: "help" });
    case "retry":
    case "relance": {
      const phase = PHASE_ALIASES[(tail[0] ?? "").toLowerCase()];
      if (phase) return ok({ name: "retry", from: phase, guidance: guidanceOf(tail.slice(1).join(" "), rest) });
      return ok({ name: "retry", guidance: guidanceOf(args, rest) });
    }
    case "skip": {
      const what = (tail[0] ?? "").toLowerCase();
      if (what === "ci" || what === "review") return ok({ name: "skip", what });
      return bad("`skip` attend `ci` ou `review`");
    }
    case "stop":
      return ok({ name: "stop" });
    case "abort":
      return ok({ name: "abort" });
    case "status":
    case "statut":
      return ok({ name: "status" });
    case "next":
      return ok({ name: "next" });
    case "restart":
      return ok({ name: "restart", confirmed: (tail[0] ?? "").toLowerCase() === "confirm" });
    case "go":
      return ok({ name: "go", guidance: guidanceOf(args, rest) });
    case "fix":
      return ok({ name: "fix", guidance: guidanceOf(args, rest) });
    case "plan":
      return ok({ name: "plan" });
    case "effort": {
      const level = EFFORT_ALIASES[(tail[0] ?? "").toLowerCase()];
      return level ? ok({ name: "effort", level }) : bad("`effort` attend `low`, `medium` ou `high`");
    }
    case "opus":
      return ok({ name: "opus" });
    case "no-chrome":
    case "nochrome":
      return ok({ name: "no-chrome" });
    case "budget": {
      const minutes = parseBudget(args);
      return minutes === null ? bad("`budget` attend une durée, ex. `4h` ou `90m`") : ok({ name: "budget", minutes });
    }
    default:
      return bad(`commande inconnue : \`${word.slice(0, 40).replace(/`/g, "")}\``);
  }
}

/** Commandes d'un commentaire, dans l'ordre. Un commentaire de l'outil (signature) n'en contient jamais. */
export function parseCommands(body: string): ParsedCommand[] {
  if (body.includes(SIGNATURE)) return [];
  return commandBlocks(body).map(({ head, rest }) => parseOne(head, rest, `${COMMAND_PREFIX} ${head}`.trim()));
}

const cmd = (text: string) => `\`${COMMAND_PREFIX} ${text}\``;

/** Réponse de `help`. */
export function helpText(terms: ForgeTerms = GITLAB_TERMS): string {
  return [
    "**Commandes SprintSaver** (réservées à l'utilisateur de l'outil et aux personnes autorisées)",
    "",
    `- ${cmd("status")} : phase, temps, compteurs, blocage`,
    `- ${cmd("retry [consigne]")} : reprend un ticket bloqué ; ${cmd("retry analyse|tests|code|review|ci [consigne]")} repart de cette phase`,
    `- ${cmd("skip ci")} : livre sans pipeline vert ; ${cmd("skip review")} : saute la review bloquée`,
    `- ${cmd("plan")} avant le démarrage, puis ${cmd("go [consigne]")} : publie le plan et attend la validation (${cmd("go")} reprend aussi un ticket mis en pause)`,
    `- ${cmd("stop")} : pause après la phase en cours ; ${cmd("abort")} : pause immédiate`,
    `- ${cmd("fix [consigne]")} sur une ${terms.mr} livrée : corrige les threads non résolus et la consigne`,
    `- ${cmd("next")} : passe ce ticket en tête de file`,
    `- ${cmd("effort low|medium|high")} : niveau d'effort de ce ticket (modèles, étapes, plafonds)`,
    `- ${cmd("opus")}, ${cmd("budget 4h")}, ${cmd("no-chrome")} : options de ce ticket`,
    `- ${cmd("restart confirm")} : repart de zéro (branche et état supprimés)`,
  ].join("\n");
}
