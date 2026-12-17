/** Étape « pushed » : branche poussée et MR Draft ouverte (ou mise à jour). */
import { mrDescription, mrTitle } from "../mr.js";
import type { TicketRun } from "../run.js";

export async function openMr(run: TicketRun): Promise<void> {
  const { gitlab } = run.deps;
  const { project, state } = run;
  await pushBranch(run);
  const existing = await gitlab.findOpenMrForBranch(project.id, state.branch);
  let mr = existing;
  if (existing) {
    await gitlab.updateMr(project.id, existing.iid, { description: mrDescription(state, true, undefined, undefined, run.terms) });
  } else {
    mr = await gitlab.createDraftMr({
      projectId: project.id,
      sourceBranch: state.branch,
      targetBranch: project.defaultBranch,
      title: mrTitle(state.title, run.iid),
      description: mrDescription(state, true, undefined, undefined, run.terms),
    });
  }
  if (!mr) throw new Error("création de la MR impossible");
  state.mrIid = mr.iid;
  state.mrUrl = mr.webUrl;
  await run.save();
}

/** Pousse la branche si HEAD n'a pas déjà été poussé par ce processus (forcé si l'historique a été réécrit). */
export async function pushBranch(run: TicketRun, opts: { force?: boolean } = {}): Promise<void> {
  const { git } = run.deps;
  const head = await git.headSha(run.wt);
  if (run.lastPushedSha === head && !opts.force) return;
  await git.push(run.wt, run.state.branch, { force: opts.force || run.rewritten || run.state.pendingForcePush === true });
  run.lastPushedSha = head;
}
