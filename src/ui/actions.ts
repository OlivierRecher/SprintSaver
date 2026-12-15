/**
 * Actions de l'interface de suivi (ADR, amendement 11). Une action poste un commentaire sur le ticket GitLab :
 * une commande `/saver`, ou une réponse aux questions d'un blocage. Rien d'autre n'est écrit ; `watch` lit le
 * commentaire comme s'il avait été tapé sur GitLab.
 *
 * Seules les commandes que le moteur accepterait dans l'état du ticket sont proposées (mêmes règles que
 * `engine/commands.ts` et `engine/resume.ts`).
 */
import type { TicketState } from "../contracts.js";
import { DELIVERED_LISTEN_MS } from "../engine/commands.js";
import { isInProgress } from "../engine/queue.js";
import { canSkipReview, inCiStage, retryTarget } from "../engine/resume.js";
import { COMMAND_PREFIX, RETRY_PHASES, type RetryPhase, type TicketOptions } from "../domain/commands.js";

export const ACTION_IDS = [
  "stop",
  "abort",
  "go",
  "retry",
  "retry-phase",
  "skip-ci",
  "skip-review",
  "fix",
  "next",
  "plan",
  "reply",
] as const;
export type ActionId = (typeof ACTION_IDS)[number];

export interface UiAction {
  id: ActionId;
  /** Libellé du bouton. */
  label: string;
  /** Commande postée, sans consigne (« /saver retry ») ; absente pour une réponse libre. */
  command?: string;
  /** Ce qui se passera, en une phrase (affiché avant l'envoi). */
  effect: string;
  tone: "primary" | "default" | "danger";
  /** Champ de texte : consigne facultative, ou réponse obligatoire. */
  text?: "optional" | "required";
  /** `retry-phase` : phases d'où le ticket peut repartir. */
  phases?: RetryPhase[];
}

/** Libellés des phases de reprise, dans le vocabulaire de l'interface. */
export const RETRY_PHASE_LABELS: Record<RetryPhase, string> = {
  analyse: "Analyse",
  tests: "Tests",
  code: "Développement",
  review: "Code review",
  ci: "CI",
};

export interface ActionContext {
  /** Ticket en cours de traitement par `watch` ou `run` en ce moment. */
  running: boolean;
  /** Ticket de la file GitLab pas encore pris en charge : déjà passé en tête ? options déjà demandées ? */
  queued?: { priority: boolean; pending?: TicketOptions };
  now: Date;
}

const cmd = (text: string) => `${COMMAND_PREFIX} ${text}`;

/** Actions possibles pour un ticket : `state` null pour un ticket de la file pas encore pris en charge. */
export function actionsFor(state: TicketState | null, ctx: ActionContext): UiAction[] {
  if (!state) {
    if (!ctx.queued) return [];
    const out: UiAction[] = [];
    if (!ctx.queued.priority) {
      out.push({
        id: "next",
        label: "Prioriser",
        command: cmd("next"),
        effect: "Le ticket passe en tête du backlog : il sera le prochain pris en charge.",
        tone: "default",
      });
    }
    if (!ctx.queued.pending?.plan) {
      out.push({
        id: "plan",
        label: "Demander le plan",
        command: cmd("plan"),
        effect: "Après l'analyse, le plan sera publié sur le ticket et attendra ton go avant les tests et le code.",
        tone: "default",
      });
    }
    return out;
  }

  // Une demande déjà posée attend son passage : rien à ajouter tant qu'elle n'est pas consommée.
  if (state.resumeRequest) return [];

  if (ctx.running) {
    return [
      {
        id: "stop",
        label: "Pause après l'étape",
        command: cmd("stop"),
        effect: "Le ticket passe en pause à la fin de l'étape en cours.",
        tone: "default",
      },
      {
        id: "abort",
        label: "Arrêter maintenant",
        command: cmd("abort"),
        effect: "La session en cours est interrompue tout de suite et le ticket passe en pause.",
        tone: "danger",
      },
    ];
  }

  if (state.pause) {
    const plan = state.pause.reason === "plan";
    return [
      {
        id: "go",
        label: plan ? "Valider le plan" : "Reprendre",
        command: cmd("go"),
        effect: plan ? "Le plan est validé : SprintSaver écrit les tests puis le code." : "Le ticket reprend là où il s'était arrêté.",
        tone: "primary",
        text: "optional",
      },
    ];
  }

  if (state.phase === "blocked") {
    const out: UiAction[] = [];
    if (state.blockedNeedsInfo) {
      out.push({
        id: "reply",
        label: "Répondre aux questions",
        effect: "Ta réponse est postée en commentaire du ticket et relance l'analyse.",
        tone: "primary",
        text: "required",
      });
    }
    out.push({
      id: "retry",
      label: "Relancer",
      command: cmd("retry"),
      effect: "Le ticket reprend sur sa branche, à l'étape où il s'est bloqué.",
      tone: state.blockedNeedsInfo ? "default" : "primary",
      text: "optional",
    });
    if (!state.rework) {
      const phases = RETRY_PHASES.filter((p) => retryTarget(p, state).ok);
      if (phases.length > 0) {
        out.push({
          id: "retry-phase",
          label: "Relancer depuis…",
          command: cmd("retry"),
          effect: "Le ticket repart de l'étape choisie, sur la branche existante.",
          tone: "default",
          text: "optional",
          phases,
        });
      }
    }
    if (inCiStage(state)) {
      out.push({
        id: "skip-ci",
        label: "Livrer sans pipeline vert",
        command: cmd("skip ci"),
        effect: "La MR est livrée sans pipeline vert ; c'est signalé dans la MR.",
        tone: "danger",
      });
    }
    if (canSkipReview(state)) {
      out.push({
        id: "skip-review",
        label: "Livrer sans code review",
        command: cmd("skip review"),
        effect: "La code review bloquée est sautée ; c'est signalé dans la MR.",
        tone: "danger",
      });
    }
    return out;
  }

  if (isInProgress(state)) {
    // En attente de reprise par `watch` (démarrage, ou un autre ticket passe d'abord).
    return [
      {
        id: "stop",
        label: "Mettre en pause",
        command: cmd("stop"),
        effect: "Le ticket passe en pause ; il ne reprendra qu'avec ton go.",
        tone: "default",
      },
    ];
  }

  // Livré : la MR reste à l'écoute de `fix` pendant DELIVERED_LISTEN_MS.
  const listening = state.mrIid !== undefined && ctx.now.getTime() - Date.parse(state.updatedAt) < DELIVERED_LISTEN_MS;
  if (state.phase === "finalized" && listening && !state.rework) {
    return [
      {
        id: "fix",
        label: "Corriger la MR",
        command: cmd("fix"),
        effect: "SprintSaver corrige les fils non résolus de la MR et ta consigne, puis répond dans chaque fil.",
        tone: "default",
        text: "optional",
      },
    ];
  }
  return [];
}

export class ActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionError";
  }
}

/**
 * Texte libre transmis tel quel, sur des lignes qui suivent la commande. Une ligne vide terminerait la consigne
 * et une ligne citée (`>`) ou commençant par `/saver` serait lue autrement : elles sont neutralisées.
 */
function guidanceLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
    .map((line) => (/^\s*(>|\/saver)/i.test(line) ? `\\${line.trimStart()}` : line));
}

/** Corps du commentaire à poster pour cette action, ou une erreur si la saisie ne convient pas. */
export function commentBody(action: UiAction, input: { phase?: string; text?: string }): string {
  const text = (input.text ?? "").trim();
  if (text.length > 4000) throw new ActionError("Texte trop long (4 000 caractères au plus).");
  if (action.id === "reply") {
    if (text === "") throw new ActionError("Écris ta réponse avant de l'envoyer.");
    if (/^\s{0,3}\/saver/im.test(text)) throw new ActionError("Une réponse ne peut pas contenir de commande /saver.");
    return text;
  }
  if (!action.command) throw new ActionError("Action sans commande.");
  let head = action.command;
  if (action.id === "retry-phase") {
    const phase = action.phases?.find((p) => p === input.phase);
    if (!phase) throw new ActionError("Choisis la phase d'où repartir.");
    head = `${head} ${phase}`;
  }
  if (action.text !== "optional" || text === "") return head;
  return [head, ...guidanceLines(text)].join("\n");
}
