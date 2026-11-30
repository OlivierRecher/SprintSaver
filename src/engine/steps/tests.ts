/** Étape « tests_green » : boucle test/fix locale (compteur testFix partagé par tous les appels du passage). */
import { FixOutput } from "../../phases/schemas.js";
import { buildTestFixPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import { StopRequested, TicketBlocked } from "../errors.js";
import { fixFacts } from "../facts.js";
import type { TicketRun } from "../run.js";
import { extractFailingTests, shortFact } from "../util.js";

export async function ensureLocalTestsGreen(run: TicketRun): Promise<void> {
  const { project, state, limits } = run;
  if (project.testMode !== "local") {
    log.info({ ticket: run.key }, "Projet en mode ci-only : la CI fera foi pour les tests");
    return;
  }
  const command = project.testCommand;
  if (!command) {
    log.warn({ ticket: run.key }, `Aucune testCommand configurée pour ${project.name} : tests locaux ignorés`);
    return;
  }
  for (;;) {
    run.checkDeadline();
    const startedAt = run.now();
    const res = await run.deps.git.run(run.wt, command, limits.commandTimeoutMin * 60_000);
    const green = res.exitCode === 0 && !res.timedOut;
    if (!green && run.stopSignal?.aborted) {
      // Probablement tuée par le Ctrl+C : ni itération test/fix consommée, ni session de correction.
      throw new StopRequested(`tests interrompus (${command})`);
    }
    const failing = green ? [] : extractFailingTests(res.output);
    const willBlock = !green && state.counters.testFix + 1 > limits.testFix;
    await run.record({
      phase: "tests-local",
      iteration: run.nextIteration("tests-local"),
      startedAt: startedAt.toISOString(),
      durationMs: res.durationMs,
      outcome: green ? "ok" : willBlock ? "blocked" : "retry",
      facts: green
        ? [`${command} : vert en ${Math.round(res.durationMs / 1000)} s`]
        : [
            res.timedOut ? `${command} : délai dépassé` : `${command} : code de sortie ${res.exitCode}`,
            ...(failing.length > 0 ? [shortFact(`tests en échec : ${failing.join(", ")}`, 400)] : []),
          ],
    });
    if (green) return;

    state.counters.testFix += 1;
    await run.save();
    if (state.counters.testFix > limits.testFix) {
      throw new TicketBlocked({
        kind: "generic",
        reason: `plafond d'itérations test/fix atteint (${limits.testFix})`,
        details: [
          `Commande : \`${command}\` (${res.timedOut ? "délai dépassé" : `code de sortie ${res.exitCode}`})`,
          ...(failing.length > 0 ? [`Tests en échec : ${failing.join(", ")}`] : []),
        ],
      });
    }

    const ticket = await run.ticketContext();
    const fix = await run.runAgent(
      "test-fix",
      FixOutput,
      buildTestFixPrompt({
        ticket,
        analysis: run.analysis(),
        tests: state.tests,
        command,
        output: res.output,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        iteration: state.counters.testFix,
      }),
      fixFacts,
    );
    run.adoptAdjustedTests(fix.output.testsAdjusted);
    await run.save();
    await run.commit(`fix: corrige les tests (#${run.iid})`);
  }
}
