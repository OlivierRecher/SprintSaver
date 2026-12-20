/** Phases agent (une session Claude chacune) et modèles connus. Sans dépendance : lu par `schema.ts` et `effort.ts`. */

export const AGENT_PHASES = [
  "analyse",
  "precedent-check",
  "write-tests",
  "implement",
  "test-fix",
  "review",
  "review-fix",
  "verify-criteria",
  "ci-fix",
  "rework",
  "rebase-fix",
  "mr-writeup",
  "ui-captures",
  "retro",
] as const;
export type AgentPhase = (typeof AGENT_PHASES)[number];

export const OPUS = "claude-opus-5-5";
export const SONNET = "claude-sonnet-5-5";
