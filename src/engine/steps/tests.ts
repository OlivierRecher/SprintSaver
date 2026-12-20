/**
 * Étape « tests_green » : boucle test/fix locale (compteur testFix partagé par tous les appels du passage).
 *
 * Chaque itération lance la commande de test du projet (mode `local`), puis les `checks` des plugins (ADR,
 * amendement 9), et s'arrête à la première en échec : sa sortie part en correction comme un test rouge.
 *
 * Juste après une implémentation qui reprend la solution d'un précédent, le plafond n'est pas un blocage : la
 * solution est écartée et l'implémentation repart de zéro, avec un nouveau compteur (amendement 14).
 */
import type { CommandResult } from "../../contracts.js";
import { FixOutput } from "../../phases/schemas.js";
import { buildTestFixPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import { StopRequested, TicketBlocked } from "../errors.js";
import { fixFacts } from "../facts.js";
import { abandonReuse, canAbandonReuse } from "../precedents.js";
import type { TicketRun } from "../run.js";
import { implement } from "./implement.js";
import { extractFailingTests, shortFact } from "../util.js";

/** Une commande à faire passer : la commande de test du projet ou un `check` de plugin. */
interface Verification {
  /** Nom affiché dans les résumés et le blocage : la commande elle-même, ou « nom (plugin) ». */
  label: string;
  command: string;
  timeoutMs: number;
}

export async function ensureLocalTestsGreen(run: TicketRun): Promise<void> {
  const verifications = verificationsFor(run);
  const { state, limits } = run;
  if (verifications.length === 0) {
    // Sans test local, rien ne peut écarter une solution reprise : son point de départ ne sert plus.
    if (state.reuseStart) {
      delete state.reuseStart;
      await run.save();
    }
    return;
  }
  for (;;) {
    run.checkDeadline();
    const startedAt = run.now();
    const passed: { v: Verification; res: CommandResult }[] = [];
    let failed: { v: Verification; res: CommandResult } | undefined;
    for (const v of verifications) {
      const res = await run.deps.git.run(run.wt, v.command, v.timeoutMs);
      if (res.exitCode === 0 && !res.timedOut) passed.push({ v, res });
      else {
        failed = { v, res };
        break;
      }
    }
    if (failed && run.stopSignal?.aborted) {
      // Probablement tuée par le Ctrl+C : ni itération test/fix consommée, ni session de correction.
      throw new StopRequested(`tests interrompus (${failed.v.command})`);
    }
    const failing = failed ? extractFailingTests(failed.res.output) : [];
    const atLimit = failed !== undefined && state.counters.testFix + 1 > limits.testFix;
    // Au plafond, une solution de précédent reprise est écartée plutôt que de bloquer (amendement 14).
    const willBlock = atLimit && !canAbandonReuse(run);
    await run.record({
      phase: "tests-local",
      iteration: run.nextIteration("tests-local"),
      startedAt: startedAt.toISOString(),
      durationMs: [...passed, ...(failed ? [failed] : [])].reduce((sum, r) => sum + r.res.durationMs, 0),
      outcome: !failed ? "ok" : willBlock ? "blocked" : "retry",
      facts: [
        ...passed.map(({ v, res }) => `${v.label} : vert en ${Math.round(res.durationMs / 1000)} s`),
        ...(failed
          ? [
              failed.res.timedOut ? `${failed.v.label} : délai dépassé` : `${failed.v.label} : code de sortie ${failed.res.exitCode}`,
              ...(failing.length > 0 ? [shortFact(`tests en échec : ${failing.join(", ")}`, 400)] : []),
            ]
          : []),
      ],
    });
    if (!failed) {
      if (state.reuseStart) {
        delete state.reuseStart;
        await run.save();
      }
      return;
    }

    const { v, res } = failed;
    state.counters.testFix += 1;
    await run.save();
    if (state.counters.testFix > limits.testFix && canAbandonReuse(run)) {
      await abandonReuse(run, `les tests ne passent pas avec elle après ${limits.testFix} correction(s)`);
      await implement(run);
      continue;
    }
    if (state.counters.testFix > limits.testFix) {
      throw new TicketBlocked({
        kind: "generic",
        limit: true,
        reason: `plafond d'itérations test/fix atteint (${limits.testFix})`,
        details: [
          `Commande : \`${v.command}\` (${res.timedOut ? "délai dépassé" : `code de sortie ${res.exitCode}`})`,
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
        command: v.command,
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

function verificationsFor(run: TicketRun): Verification[] {
  const { project, limits } = run;
  const defaultTimeout = limits.commandTimeoutMin * 60_000;
  const list: Verification[] = [];
  if (project.testMode !== "local") {
    log.info({ ticket: run.key }, "Projet en mode ci-only : la CI fera foi pour les tests");
  } else if (!project.testCommand) {
    log.warn({ ticket: run.key }, `Aucune testCommand configurée pour ${project.name} : tests locaux ignorés`);
  } else {
    list.push({ label: project.testCommand, command: project.testCommand, timeoutMs: defaultTimeout });
  }
  for (const c of run.extensions.checks(project.name)) {
    list.push({ label: `${c.name} (${c.plugin})`, command: c.run, timeoutMs: c.timeoutMin ? c.timeoutMin * 60_000 : defaultTimeout });
  }
  return list;
}
