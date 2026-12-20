/**
 * Blocage d'un ticket (ADR § 8) : travail en cours commité et poussé, statut « bloqué », commentaire qui
 * propose la commande utile, MR mise à jour.
 */
import { existsSync } from "node:fs";
import { TICKET_EFFORTS, type TicketEffort } from "../../config/effort.js";
import { baseCiBrokenComment, blockedComment, needsInfoComment } from "../../domain/comments.js";
import { log } from "../../log.js";
import type { BlockCause } from "../errors.js";
import { mrDescription } from "../mr.js";
import type { TicketRun } from "../run.js";
import { errorMessage } from "../util.js";

export async function block(run: TicketRun, cause: BlockCause): Promise<void> {
  const { git, gitlab } = run.deps;
  const { project, state: st } = run;
  log.warn({ ticket: run.key, phase: st.phase, reason: cause.reason }, `${run.key} bloqué : ${cause.reason}`);

  const safe = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      log.error({ err, ticket: run.key }, `Blocage de ${run.key} : ${what} impossible (${errorMessage(err)})`);
    }
  };

  if (existsSync(st.worktreePath)) {
    // Rebase arrêté (conflits de ce passage, ou laissé par un crash avant la reprise) : annulé avant le WIP,
    // sinon le commit irait sur la HEAD détachée du rebase. Sans effet s'il n'y en a pas.
    await safe("annulation du rebase", () => git.rebaseAbort(st.worktreePath));
    await safe("commit WIP", async () => {
      if (await git.isDirty(st.worktreePath)) await git.commitAll(st.worktreePath, "wip: travail en cours SprintSaver");
    });
    await safe("push de la branche", async () => {
      const head = await git.headSha(st.worktreePath);
      if (st.baseShaAtStart === undefined || head !== st.baseShaAtStart) {
        // Branche rebasée pendant ce passage ou lors d'un passage interrompu, pas encore poussée.
        await git.push(st.worktreePath, st.branch, { force: run.rewritten || st.pendingForcePush === true });
      }
    });
  }
  // Avant le commentaire : toute réponse à celui-ci est postérieure (reprise sur réponse, amendement 8).
  st.blockedAt = run.now().toISOString();
  await safe("statut bloqué", () => gitlab.setStatus(project, run.iid, "blocked"));
  await safe("commentaire de blocage", () => gitlab.comment(project.id, run.iid, blockComment(run, cause)));
  // Retouche d'une MR livrée : sa description (captures comprises) reste telle qu'elle a été livrée.
  if (st.mrIid !== undefined && !st.rework) {
    const mrIid = st.mrIid;
    await safe("mise à jour de la MR", () =>
      gitlab.updateMr(project.id, mrIid, { description: mrDescription(st, true, undefined, undefined, run.terms) }),
    );
  }

  st.phaseBeforeBlock = st.phase;
  st.blockedByCi = isCiBlock(cause) || undefined;
  st.blockedNeedsInfo = cause.kind === "needs-info" || undefined;
  // Avec l'extrait de sortie : affiché par `run`/`status` et lu par la rétro.
  st.blockedReason = cause.kind === "generic" && cause.output ? `${cause.reason}\n${cause.output}` : cause.reason;
  st.phase = "blocked";
  await run.save();
  await run.refreshStatusNote();
  await run.emit("ticket.blocked", { reason: cause.reason });
}

function blockComment(run: TicketRun, cause: BlockCause): string {
  const { config } = run.deps;
  const me = config.forge.username; // l'humain, jamais le bot d'un jeton de projet
  switch (cause.kind) {
    case "needs-info": {
      const author = run.loadedTicket?.issue.authorUsername;
      return needsInfoComment(cause.questions, author ? [author, me] : [me], config.triggerLabel);
    }
    case "base-ci":
      return baseCiBrokenComment({
        defaultBranch: run.project.defaultBranch,
        pipelineUrl: cause.pipelineUrl,
        branch: run.state.branch,
        mentions: [me],
        sharedJobs: cause.sharedJobs,
        jobs: cause.jobs,
        triggerLabel: config.triggerLabel,
        terms: run.terms,
      });
    case "generic":
      return blockedComment({
        reason: cause.reason,
        details: cause.details,
        jobs: cause.jobs,
        output: cause.output,
        skipCi: cause.ci === true,
        skipReview: cause.review === true,
        raiseEffort: cause.limit ? higherEffort(run.effort.level) : undefined,
        branch: run.state.branch,
        mrUrl: run.state.mrUrl,
        mentions: [me],
        triggerLabel: config.triggerLabel,
        terms: run.terms,
      });
  }
}

/** Niveau d'effort au-dessus de celui du ticket, proposé quand un plafond est atteint ; aucun au niveau le plus haut. */
function higherEffort(level: TicketEffort): TicketEffort | undefined {
  return TICKET_EFFORTS[TICKET_EFFORTS.indexOf(level) + 1];
}

/** Blocage de la boucle CI (base cassée, plafond, pipeline annulé ou trop long). */
function isCiBlock(cause: BlockCause): boolean {
  return cause.kind === "base-ci" || (cause.kind === "generic" && cause.ci === true);
}
