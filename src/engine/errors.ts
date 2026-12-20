/** Erreurs du moteur et cause d'un blocage (ADR § 8). */
import { AgentRunError, ProjectCommandError } from "../contracts.js";
import type { JobLogExcerpt } from "../domain/comments.js";
import { codeSpan } from "../domain/markdown.js";
import { usefulExcerpt } from "../output-excerpt.js";
import { errorMessage, shortFact } from "./util.js";

/** Extrait du log d'un job CI ou d'une sortie de commande dans un commentaire de blocage. */
export const BLOCK_LOG_EXCERPT_CHARS = 1_500;

/** Option incompatible avec l'état du ticket (`run --accept-ci` hors CI). */
export class InvalidRunOption extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRunOption";
  }
}

/** Cause d'un blocage, qui détermine le commentaire posté. */
export type BlockCause =
  | {
      kind: "generic";
      reason: string;
      details: string[];
      jobs?: JobLogExcerpt[];
      /** Extrait de la sortie d'une commande en échec (setup…), montré en bloc de code. */
      output?: string;
      /** Blocage de la boucle CI : `skip ci` peut livrer quand même. */
      ci?: boolean;
      /** Blocage de la boucle de review : `skip review` peut la sauter. */
      review?: boolean;
      /** Plafond du niveau d'effort atteint (itérations, durée) : un niveau supérieur peut passer. */
      limit?: boolean;
    }
  | { kind: "needs-info"; reason: string; questions: string[] }
  | {
      kind: "base-ci";
      reason: string;
      pipelineUrl: string;
      /** Jobs en échec sur le ticket comme sur la base : blocage sans relance. */
      sharedJobs?: string[];
      jobs?: JobLogExcerpt[];
    };

/** Levée par une étape pour faire passer le ticket en `blocked`. */
export class TicketBlocked extends Error {
  constructor(readonly block: BlockCause) {
    super(block.reason);
    this.name = "TicketBlocked";
  }
}

/**
 * Arrêt demandé pendant une étape : le Ctrl+C du terminal atteint aussi les commandes lancées par git/gitops
 * (tests, setup), qui échouent alors pour une raison étrangère au ticket. L'état est conservé, sans blocage.
 */
export class StopRequested extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StopRequested";
  }
}

export const AGENT_ERROR_LABELS: Record<AgentRunError["reason"], string> = {
  max_turns: "nombre maximal de tours atteint",
  invalid_output: "sortie structurée invalide",
  execution_error: "erreur d'exécution",
  aborted: "session interrompue",
};

export function toBlockCause(err: unknown): BlockCause {
  if (err instanceof TicketBlocked) return err.block;
  if (err instanceof ProjectCommandError) {
    return {
      kind: "generic",
      reason: err.message,
      details: [`Commande : ${codeSpan(err.command)}`],
      output: usefulExcerpt(err.output, BLOCK_LOG_EXCERPT_CHARS, 15),
    };
  }
  if (err instanceof AgentRunError) {
    return {
      kind: "generic",
      reason: `session « ${err.phase} » en échec : ${AGENT_ERROR_LABELS[err.reason]}`,
      details: [shortFact(err.message, 500)],
    };
  }
  return { kind: "generic", reason: `erreur technique : ${errorMessage(err)}`, details: [] };
}
