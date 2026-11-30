/**
 * Rebase sur la branche par défaut, conflits résolus par l'agent (phase `rebase-fix`) : au plus
 * MAX_REBASE_FIX_ATTEMPTS_PER_STOP tentatives par arrêt (commit en conflit), MAX_REBASE_STOPS arrêts.
 */
import { FixOutput } from "../../phases/schemas.js";
import { buildRebaseFixPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import { TicketBlocked } from "../errors.js";
import { fixFacts } from "../facts.js";
import type { TicketRun } from "../run.js";
import { shortFact } from "../util.js";

/** Tentatives de résolution par arrêt du rebase (un commit en conflit). */
export const MAX_REBASE_FIX_ATTEMPTS_PER_STOP = 2;
/** Plafond global d'arrêts du rebase (commits en conflit) sur une finalisation. */
export const MAX_REBASE_STOPS = 10;

export interface RebaseResult {
  /** HEAD a changé (la base a bougé ou des conflits ont été résolus). */
  moved: boolean;
  head: string;
  /** Nombre d'arrêts du rebase (0 : rebase propre). */
  stops: number;
  conflicted: string[];
}

export async function rebaseWithFixes(run: TicketRun): Promise<RebaseResult> {
  const { git } = run.deps;
  const { project } = run;
  const before = await git.headSha(run.wt);
  let rebase = await git.rebaseOnDefault(project, run.wt);
  const conflicted = new Set<string>();
  let stops = 0;
  let attemptsThisStop = 0;
  let currentStop: string | null = null;
  while (!rebase.ok) {
    for (const f of rebase.conflictedFiles) conflicted.add(f);
    const stopId = await rebaseStopId(run, rebase.conflictedFiles);
    if (stopId !== currentStop) {
      currentStop = stopId;
      stops += 1;
      attemptsThisStop = 0;
    }
    if (attemptsThisStop >= MAX_REBASE_FIX_ATTEMPTS_PER_STOP || stops > MAX_REBASE_STOPS) {
      await git.rebaseAbort(run.wt);
      throw new TicketBlocked({
        kind: "generic",
        reason:
          stops > MAX_REBASE_STOPS
            ? `conflits de rebase sur ${project.defaultBranch} : plus de ${MAX_REBASE_STOPS} commits en conflit`
            : `conflits de rebase sur ${project.defaultBranch} non résolus après ${MAX_REBASE_FIX_ATTEMPTS_PER_STOP} tentatives sur le même commit`,
        details: [`Fichiers en conflit : ${[...conflicted].join(", ")}`, `Arrêts du rebase : ${Math.min(stops, MAX_REBASE_STOPS + 1)}`],
      });
    }
    attemptsThisStop += 1;
    const files = rebase.conflictedFiles;
    const ticket = await run.ticketContext();
    const fix = await run.runAgent(
      "rebase-fix",
      FixOutput,
      buildRebaseFixPrompt({
        ticket,
        analysis: run.analysis(),
        defaultBranch: project.defaultBranch,
        conflictedFiles: files,
        attempt: attemptsThisStop,
      }),
      (o) => [shortFact(`conflits : ${files.join(", ")}`), ...fixFacts(o)],
    );
    run.adoptAdjustedTests(fix.output.testsAdjusted);
    // Marqueurs de conflit restants : `rebaseContinue` renvoie le même arrêt, compté comme une tentative ratée.
    rebase = await git.rebaseContinue(run.wt);
  }
  const head = await git.headSha(run.wt);
  return { moved: head !== before, head, stops, conflicted: [...conflicted] };
}

/** Identifiant de l'arrêt courant du rebase : le commit en cours d'application (REBASE_HEAD). */
async function rebaseStopId(run: TicketRun, conflictedFiles: string[]): Promise<string> {
  try {
    const res = await run.deps.git.run(run.wt, "git rev-parse --verify -q REBASE_HEAD", 60_000);
    const sha = res.output.trim().split(/\s+/)[0] ?? "";
    if (res.exitCode === 0 && sha) return `commit:${sha}`;
  } catch (err) {
    log.debug({ err, ticket: run.key }, "REBASE_HEAD illisible");
  }
  return `files:${[...conflictedFiles].sort().join(",")}`;
}
