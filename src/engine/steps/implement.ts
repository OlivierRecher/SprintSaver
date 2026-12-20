/** Étape « implemented » : le code qui fait passer les tests. */
import { ImplementOutput } from "../../phases/schemas.js";
import { buildImplementPrompt } from "../../phases/prompts.js";
import { markReuseStart } from "../precedents.js";
import type { TicketRun } from "../run.js";
import { mergeTests } from "../util.js";

export async function implement(run: TicketRun): Promise<void> {
  const analysis = run.analysis();
  const ticket = await run.ticketContext();
  await markReuseStart(run);
  const res = await run.runAgent(
    "implement",
    ImplementOutput,
    buildImplementPrompt({ ticket, analysis, tests: run.state.tests, existingWork: run.state.priorCommits }),
    (o) => [
      `tests verts d'après l'agent : ${o.testsPassingLocally ? "oui" : "non"}`,
      ...(o.testsAdjusted.length > 0 ? [`${o.testsAdjusted.length} test(s) ajusté(s)`] : []),
    ],
  );
  run.state.tests = mergeTests(run.state.tests, res.output.testsAdjusted);
  await run.save();
  const prefix = analysis.type === "bug" ? "fix" : "feat";
  await run.commit(`${prefix}: ${run.state.title.replace(/\s+/g, " ").trim()} (#${run.iid})`);
}
