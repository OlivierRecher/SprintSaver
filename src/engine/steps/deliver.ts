/**
 * Étape « finalized » (ADR § 7.7) : rebase, rédaction de la MR, MR Ready, cases prouvées cochées, statut
 * « livré en review », commentaire de livraison. Sous-étapes persistées dans `deliverySteps` : une reprise
 * saute celles déjà faites. Une fois la MR passée en Ready, le worktree n'est plus nécessaire.
 */
import { checkBoxesByText } from "../../domain/checkboxes.js";
import { deliveredComment } from "../../domain/comments.js";
import { MrWriteupOutput } from "../../phases/schemas.js";
import { buildMrWriteupPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import { mrDescription, mrTitle } from "../mr.js";
import type { TicketRun } from "../run.js";
import { shortFact } from "../util.js";
import { ciLoop } from "./ci.js";
import { pushBranch } from "./push.js";
import { rebaseWithFixes } from "./rebase.js";
import { ensureReviewed, reviewDue, reviewLoop } from "./review.js";
import { removeTicketWorktrees, showcase } from "./showcase.js";
import { ensureLocalTestsGreen } from "./tests.js";

export async function deliver(run: TicketRun): Promise<void> {
  const { gitlab } = run.deps;
  const { project, state } = run;
  const mrIid = state.mrIid;
  if (mrIid === undefined) throw new Error("aucune MR enregistrée pour ce ticket");
  state.deliverySteps ??= {};
  const steps = state.deliverySteps;

  if (!steps.mrReady) {
    steps.summary = await rebaseAndMarkReady(run, mrIid);
    steps.mrReady = true;
    await run.save();
  } else {
    log.info({ ticket: run.key, mr: state.mrUrl }, "Reprise de la livraison : MR déjà passée en Ready");
  }
  const analysis = run.analysis();
  // Cases prouvées cochées sur le ticket (description relue fraîchement).
  const testable = analysis.criteria.filter((c) => c.testable);
  const proven = state.proofs.filter((p) => p.proven && testable.some((c) => c.index === p.index)).map((p) => p.index);
  if (!steps.boxesChecked) {
    // Par index ET texte : la description a pu changer depuis l'analyse (case ajoutée ou déplacée).
    // Seules les cases de la description sont cochées : celles des commentaires appartiennent à leurs auteurs.
    const fresh = await gitlab.getIssue(project.id, run.iid);
    const checked = checkBoxesByText(
      fresh.description,
      analysis.criteria.filter((c) => c.noteId === undefined && proven.includes(c.index)).map((c) => ({ index: c.index, text: c.text })),
    );
    if (checked !== fresh.description) await gitlab.updateIssueDescription(project.id, run.iid, checked);
    steps.boxesChecked = true;
    await run.save();
  }

  // Statut, commentaire de livraison, nettoyage.
  if (!steps.statusSet) {
    await gitlab.setStatus(project, run.iid, "inReview");
    steps.statusSet = true;
    await run.save();
  }
  if (!steps.commented) {
    await gitlab.comment(
      project.id,
      run.iid,
      deliveredComment({
        mrUrl: state.mrUrl ?? "",
        provenCount: proven.length,
        totalTestable: testable.length,
        untestable: analysis.criteria.filter((c) => !c.testable).map((c) => `${c.text}${c.reason ? ` (${c.reason})` : ""}`),
        terms: run.terms,
      }),
    );
    steps.commented = true;
    await run.save();
  }
  if (!steps.worktreeRemoved) {
    await removeTicketWorktrees(run);
    steps.worktreeRemoved = true;
    await run.save();
  }
}

/** Rebase, tests/review/CI si besoin, rédaction de la MR puis Ready. Retourne le résumé rédigé. */
async function rebaseAndMarkReady(run: TicketRun, mrIid: number): Promise<string> {
  const { git, gitlab, config } = run.deps;
  const { project, state } = run;

  // Rebase laissé arrêté par un crash ou un arrêt (rebase-fix interrompu) : annulé, il est refait.
  // Sans effet s'il n'y en a pas.
  await git.rebaseAbort(run.wt);
  // Travail non relu (correctif commité puis interruption) : relu AVANT le rebase, sinon un rebase propre
  // déplacerait reviewedSha par-dessus et le delta ne serait jamais relu.
  await ensureReviewed(run);

  const rebase = await rebaseWithFixes(run);
  if (rebase.moved) {
    state.pendingForcePush = true;
    if (rebase.stops === 0) {
      // Rebase propre : le contenu relu est inchangé, seule la base a bougé (le delta éventuel a été relu
      // avant le rebase). La prochaine review de delta part du HEAD rebasé (sinon elle embarquerait tout l'amont).
      state.reviewedSha = rebase.head;
    } else {
      state.pendingRebaseReview = rebase.conflicted;
    }
    await run.save();
  }
  // pendingForcePush couvre un crash entre le rebase et la fin de la CI : à la reprise,
  // le rebase est un no-op mais la branche distante n'est pas à jour.
  if (state.pendingForcePush) {
    run.rewritten = true;
    log.info({ ticket: run.key, conflicts: rebase.conflicted }, "Branche rebasée : nouvelle passe de tests, de review et de CI");
    await ensureLocalTestsGreen(run);
    const rebaseReview = state.pendingRebaseReview;
    if (rebaseReview) {
      await reviewLoop(run, "rebase", rebaseReview);
      state.pendingRebaseReview = undefined;
      await run.save();
    } else {
      // Correctifs `fix:` éventuels de la boucle de tests après le rebase.
      await reviewLoop(run, "delta");
    }
    await pushBranch(run, { force: true });
    await ciLoop(run);
    state.pendingForcePush = false;
    await run.save();
  }
  // Avant la rédaction : HEAD relu (preuves à jour) et validé par la CI (ex. reprise d'un état antérieur à
  // ciGreenSha) ; sinon boucle CI, qui relit d'abord ce qui doit l'être.
  const head = await git.headSha(run.wt);
  if (reviewDue(run, head) || state.ciGreenSha !== head) await ciLoop(run);

  // Description finale, MR Ready et assignée.
  const analysis = run.analysis();
  const ticket = await run.ticketContext();
  const diff = await git.diffAgainstBase(project, run.wt);
  const writeup = await run.runAgent(
    "mr-writeup",
    MrWriteupOutput,
    buildMrWriteupPrompt({ ticket, analysis, tests: state.tests, proofs: state.proofs, nits: state.nits, diff }),
    (o) => [shortFact(`titre : ${o.title}`), shortFact(`nature : ${o.changeKinds.join(", ") || "interne"}`)],
  );
  const shown = await showcase(run, writeup.output, ticket, analysis, diff);
  await gitlab.updateMr(project.id, mrIid, {
    title: mrTitle(writeup.output.title, run.iid),
    description: mrDescription(state, false, writeup.output.summary, shown, run.terms),
    // Toujours l'humain de la config : avec un Project Access Token, l'auteur de la MR est le bot du projet
    // (ADR, amendement 1). Le moteur ne déduit jamais l'utilisateur du jeton.
    assignees: [{ id: config.forge.userId, username: config.forge.username }],
  });
  await gitlab.markMrReady(project.id, mrIid);
  return writeup.output.summary;
}
