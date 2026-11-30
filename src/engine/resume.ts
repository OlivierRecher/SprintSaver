/** Où repart un ticket après `retry <phase>` (ADR, amendement 8). Partagé par les commandes et le moteur. */
import { TICKET_PHASES, type TicketPhase, type TicketState } from "../contracts.js";
import type { RetryPhase } from "../domain/commands.js";

export type RetryTarget = { ok: true; phase: TicketPhase } | { ok: false; reason: string };

export function phaseIndex(phase: TicketPhase): number {
  return TICKET_PHASES.indexOf(phase as (typeof TICKET_PHASES)[number]);
}

/** Dernière phase atteinte (avant le blocage pour un ticket bloqué). */
export function reachedPhase(state: TicketState): TicketPhase {
  return state.phase === "blocked" ? (state.phaseBeforeBlock ?? "picked") : state.phase;
}

function reachedAtLeast(state: TicketState, phase: TicketPhase): boolean {
  const reached = phaseIndex(reachedPhase(state));
  return reached >= 0 && reached >= phaseIndex(phase);
}

/** Phase « atteinte » à poser pour que le moteur exécute `from` ensuite, ou la raison de l'impossibilité. */
export function retryTarget(from: RetryPhase, state: TicketState): RetryTarget {
  const noAnalysis: RetryTarget = { ok: false, reason: "pas d'analyse pour ce ticket : utilisez `retry analyse`" };
  const tooEarly = (what: string): RetryTarget => ({
    ok: false,
    reason: `le ticket n'a pas encore atteint ${what} : utilisez une phase plus tôt`,
  });
  switch (from) {
    case "analyse":
      return { ok: true, phase: reachedAtLeast(state, "prepared") ? "prepared" : "picked" };
    case "tests":
      return state.analysis ? { ok: true, phase: "analysed" } : noAnalysis;
    case "code":
      if (!state.analysis) return noAnalysis;
      return reachedAtLeast(state, "tests_written") ? { ok: true, phase: "tests_written" } : tooEarly("l'écriture des tests");
    case "review":
      if (!state.analysis) return noAnalysis;
      return reachedAtLeast(state, "tests_green") ? { ok: true, phase: "tests_green" } : tooEarly("des tests verts");
    case "ci":
      if (!state.analysis) return noAnalysis;
      if (!reachedAtLeast(state, "reviewed")) return tooEarly("la fin de la review");
      return { ok: true, phase: state.mrIid !== undefined ? "pushed" : "reviewed" };
  }
}

/** `skip review` : la review a commencé (tests verts) et la CI n'a pas encore validé la branche. */
export function canSkipReview(state: TicketState): boolean {
  return Boolean(state.analysis) && reachedAtLeast(state, "tests_green") && !reachedAtLeast(state, "finalized");
}

/** `skip ci` : le ticket est arrêté ou bloqué pendant la CI (même règle que `run --accept-ci`). */
export function inCiStage(state: TicketState): boolean {
  return state.phase === "pushed" || (state.phase === "blocked" && state.blockedByCi === true);
}
