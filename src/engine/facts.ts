/** Faits courts des résumés de phase (lus par la rétro), tirés des sorties des sessions. */
import type { Finding } from "../contracts.js";
import type { FixOutput } from "../phases/schemas.js";
import type { ReviewMode } from "../phases/prompts.js";
import { shortFact } from "./util.js";

export function fixFacts(o: FixOutput): string[] {
  return [
    shortFact(`cause : ${o.rootCause}`),
    ...(o.unrelatedToTicket ? ["échec jugé sans rapport avec le ticket"] : []),
    ...(o.testsAdjusted.length > 0 ? [`${o.testsAdjusted.length} test(s) ajusté(s)`] : []),
  ];
}

export function findingFacts(findings: Finding[], mode: ReviewMode, reviewer?: string): string[] {
  const blocking = findings.filter((f) => f.severity === "blocking");
  return [
    `review ${mode}${reviewer ? ` (${reviewer})` : ""} : ${blocking.length} bloquant(s), ${findings.length - blocking.length} nit(s)`,
    ...blocking.map((f) => shortFact(`[${f.category}] ${f.file ? `${f.file} : ` : ""}${f.description}`)),
  ];
}
