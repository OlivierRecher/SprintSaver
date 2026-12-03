/**
 * Retouche d'une MR livrée, `/saver fix` (ADR, amendement 8) : les fils non résolus et la consigne passent par
 * une session `rework`, puis tests, review du delta, push et CI comme pour le ticket. Chaque fil reçoit une
 * réponse, ceux corrigés sont résolus. Un blocage garde la retouche (`state.rework`) : `retry` la reprend.
 */
import type { MrThread } from "../../contracts.js";
import { reworkComment } from "../../domain/comments.js";
import { ReworkOutput } from "../../phases/schemas.js";
import { buildReworkPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import type { TicketRun } from "../run.js";
import { errorMessage, shortFact } from "../util.js";
import { ciLoop } from "./ci.js";
import { ensureWorktree } from "./prepare.js";
import { reviewLoop } from "./review.js";
import { removeTicketWorktrees } from "./showcase.js";
import { ensureLocalTestsGreen } from "./tests.js";

export async function rework(run: TicketRun): Promise<void> {
  const { gitlab } = run.deps;
  const { project, state } = run;
  const mrIid = state.mrIid;
  if (mrIid === undefined) throw new Error("aucune MR enregistrée pour ce ticket");
  run.checkDeadline();
  await gitlab.setStatus(project, run.iid, "inProgress");
  await ensureWorktree(run);
  await run.refreshStatusNote();

  const threads = await gitlab.listOpenMrThreads(project.id, mrIid);
  const guidance = state.rework?.guidance;
  const ticket = await run.ticketContext();
  const res = await run.runAgent(
    "rework",
    ReworkOutput,
    buildReworkPrompt({ ticket, analysis: run.analysis(), tests: state.tests, threads, guidance }),
    (o) => [`${o.threads.filter((t) => t.outcome === "fixed").length}/${threads.length} fil(s) corrigé(s)`, shortFact(o.summary)],
  );
  run.adoptAdjustedTests(res.output.testsAdjusted);
  await run.save();
  await run.commit(`fix(review): retouches demandées sur la MR (#${run.iid})`);
  await ensureLocalTestsGreen(run);
  await reviewLoop(run, "delta");
  await ciLoop(run);

  const outcomes = await answerThreads(run, mrIid, threads, res.output.threads);
  await gitlab.commentMr(project.id, mrIid, reworkComment({ summary: res.output.summary, ...outcomes }));
  await gitlab.setStatus(project, run.iid, "inReview");
  await removeTicketWorktrees(run);
  state.rework = undefined;
  state.phase = "finalized";
  await run.save();
  await run.refreshStatusNote();
  await run.emit("mr.reworked");
  log.info({ ticket: run.key, mr: state.mrUrl }, `${run.key} : retouches de la MR livrées`);
}

/** Répond dans chaque fil et résout ceux corrigés ; une erreur sur un fil n'arrête pas les autres. */
async function answerThreads(
  run: TicketRun,
  mrIid: number,
  threads: MrThread[],
  answers: ReworkOutput["threads"],
): Promise<{ fixed: number; declined: number; questions: number }> {
  const { gitlab } = run.deps;
  const known = new Set(threads.map((t) => t.id));
  const counts = { fixed: 0, declined: 0, questions: 0 };
  for (const a of answers) {
    if (!known.has(a.id)) continue;
    try {
      if (a.reply.trim() !== "") await gitlab.replyToMrThread(run.project.id, mrIid, a.id, a.reply.trim());
      if (a.outcome === "fixed") {
        await gitlab.resolveMrThread(run.project.id, mrIid, a.id);
        counts.fixed += 1;
      } else if (a.outcome === "declined") counts.declined += 1;
      else counts.questions += 1;
    } catch (err) {
      log.warn({ err, ticket: run.key, thread: a.id }, `Réponse au fil ${a.id} impossible (${errorMessage(err)})`);
    }
  }
  return counts;
}
