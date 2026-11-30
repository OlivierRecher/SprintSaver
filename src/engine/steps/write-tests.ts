/** Étape « tests_written » : tests des critères testables écrits avant le code (red). */
import { WriteTestsOutput } from "../../phases/schemas.js";
import { buildWriteTestsPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import type { TicketRun } from "../run.js";
import { mergeTests, shortFact } from "../util.js";

export async function writeTests(run: TicketRun): Promise<void> {
  const analysis = run.analysis();
  if (!analysis.criteria.some((c) => c.testable)) {
    log.info({ ticket: run.key }, "Aucun critère testable : pas de phase d'écriture des tests");
    return;
  }
  const ticket = await run.ticketContext();
  const res = await run.runAgent(
    "write-tests",
    WriteTestsOutput,
    buildWriteTestsPrompt({ ticket, analysis, existingWork: run.state.priorCommits }),
    (o) => [
      `${o.tests.length} test(s) déclaré(s)`,
      ...o.tests.map((t) => shortFact(`${t.change === "added" ? "ajouté" : "modifié"} ${t.name} → critères ${t.criteria.join(",")}`)),
    ],
  );
  run.state.tests = mergeTests(run.state.tests, res.output.tests);
  await run.save();
  await run.commit(`test: tests des critères du ticket #${run.iid}`);
}
