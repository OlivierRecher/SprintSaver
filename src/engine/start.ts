/**
 * Démarrage et reprises d'un ticket : prise du label déclencheur, nouvel état, ou état repris selon la demande
 * (reprise d'un blocage, `retry <phase>`, `skip review`, `skip ci`/`--accept-ci`, `/saver fix`). Chaque fonction
 * pose l'état du passage (`run.begin`) et le sauvegarde ; `run.execute` enchaîne ensuite les étapes.
 */
import { TICKET_PHASES, type Issue, type TicketState } from "../contracts.js";
import { paths } from "../config/paths.js";
import type { RetryPhase } from "../domain/commands.js";
import { log } from "../log.js";
import { InvalidRunOption } from "./errors.js";
import { canSkipReview, retryTarget } from "./resume.js";
import type { TicketRun } from "./run.js";
import { ensureWorktree } from "./steps/prepare.js";
import { branchName, errorMessage } from "./util.js";

const MAX_GUIDANCE = 5;

/**
 * Retrait du label déclencheur : c'est le verrou de prise en charge (ADR § 4). Obligatoire : s'il échoue,
 * le ticket n'est pas démarré (aucun état créé ni réinitialisé, aucun commentaire), sinon il serait repris
 * et recommenté à chaque cycle de polling.
 */
export async function takeTriggerLabel(run: TicketRun): Promise<void> {
  const label = run.deps.config.triggerLabel;
  try {
    await run.deps.gitlab.removeLabel(run.project.id, run.iid, label);
  } catch (err) {
    log.error({ err, ticket: run.key }, `Retrait du label « ${label} » de ${run.key} impossible : ticket non démarré`);
    throw new Error(`prise en charge de ${run.key} annulée : retrait du label « ${label} » impossible (${errorMessage(err)})`);
  }
}

/**
 * Le label a été retiré mais l'état n'a pas pu être créé ou enregistré : sans label ni état, le ticket
 * serait perdu sans trace. On remet le label (best-effort) pour qu'il soit repris au prochain cycle.
 */
export async function restoreLabelOnFailure(run: TicketRun, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    const label = run.deps.config.triggerLabel;
    try {
      await run.deps.gitlab.addLabel(run.project.id, run.iid, label);
      log.error({ err, ticket: run.key }, `État de ${run.key} impossible à enregistrer : label « ${label} » remis (${errorMessage(err)})`);
    } catch (e) {
      log.error(
        { err, ticket: run.key, labelErr: e },
        `État de ${run.key} impossible à enregistrer et label « ${label} » impossible à remettre : remettez-le à la main (${errorMessage(err)})`,
      );
    }
    throw err;
  }
}

export async function createState(run: TicketRun, issue: Issue): Promise<void> {
  const now = run.now().toISOString();
  const pending = await takePendingOptions(run);
  run.begin({
    version: 1,
    key: run.key,
    projectName: run.project.name,
    projectId: run.project.id,
    iid: run.iid,
    title: issue.title,
    webUrl: issue.webUrl,
    phase: "picked",
    branch: branchName(run.iid, issue.title),
    worktreePath: paths.worktree(run.key),
    startedAt: now,
    updatedAt: now,
    resumeCount: 0,
    counters: { testFix: 0, review: 0, ci: 0 },
    tests: [],
    nits: [],
    proofs: [],
    flakyJobs: [],
    activeMs: 0,
    // Un worktree laissé par un passage précédent (état supprimé) n'est pas réutilisé tel quel.
    recreateWorktree: true,
    ...(pending ? { options: pending } : {}),
    ...(run.isolated ? { isolated: true } : {}),
  });
  log.info({ ticket: run.key, branch: run.state.branch }, `Prise en charge de ${run.key} : ${issue.title}`);
  await run.save();
  if (pending) await clearPendingOptions(run);
}

/**
 * Reprise d'un ticket bloqué (ADR § 6) : même branche, compteurs et durée à zéro, analyse refaite. Le
 * worktree conservé pour inspection est recréé depuis le remote (la branche poussée au blocage fait foi).
 */
export async function resumeBlocked(run: TicketRun, previous: TicketState, guidance?: string): Promise<void> {
  const {
    resumeRequest: _request,
    pause: _pause,
    blockedNeedsInfo: _needsInfo,
    blockedAt: _blockedAt,
    reviewSkipped: _skipped,
    rework: _rework,
    blockedReason: _reason,
    phaseBeforeBlock: _before,
    reviewedSha: _sha,
    ciGreenSha: _green,
    ciNoRunnerPipelineUrl: _noRunner,
    ciAccepted: _accepted,
    blockedByCi: _byCi,
    pendingForcePush: _force,
    pendingRebaseReview: _rebase,
    proofsStale: _stale,
    priorCommits: _prior,
    deliverySteps: _delivery,
    reuseStart: _reuseStart,
    ...rest
  } = previous;
  run.begin({
    ...rest,
    phase: "picked",
    resumeCount: previous.resumeCount + 1,
    counters: { testFix: 0, review: 0, ci: 0 },
    startedAt: run.now().toISOString(),
    activeMs: 0,
    recreateWorktree: true,
    pickupCommented: false,
    nits: [],
    proofs: [],
    flakyJobs: [],
    ciRetriedShas: [],
    ...withGuidance(previous.guidance, guidance),
  });
  log.info(
    { ticket: run.key, resumeCount: run.state.resumeCount },
    `Reprise du ticket bloqué ${run.key} (bloqué pour : ${previous.blockedReason ?? "?"})`,
  );
  await run.save();
}

/**
 * `run --accept-ci` (ADR, amendement 7) : reprise d'un ticket bloqué ou interrompu pendant la CI, sans refaire
 * l'analyse. La boucle CI acceptera le HEAD poussé. Un worktree supprimé depuis le blocage est recréé depuis
 * le remote.
 */
export async function resumeAcceptingCi(run: TicketRun, previous: TicketState): Promise<void> {
  const {
    blockedReason: _reason,
    blockedAt: _blockedAt,
    phaseBeforeBlock: _before,
    blockedByCi: _byCi,
    resumeRequest: _request,
    pause: _pause,
    ...rest
  } = previous;
  run.begin({ ...rest, phase: "pushed" });
  log.warn({ ticket: run.key }, `${run.key} : CI acceptée manuellement, livraison sans pipeline vert`);
  await run.save();
  await ensureWorktree(run);
}

/**
 * `retry <phase>` : repart de cette phase, sur la branche et le worktree existants, compteurs et durée à zéro.
 * Les résultats des phases suivantes (preuves, review, CI) sont à refaire.
 */
export async function resumeFrom(run: TicketRun, previous: TicketState, from: RetryPhase, guidance?: string): Promise<void> {
  const target = retryTarget(from, previous);
  if (!target.ok) throw new InvalidRunOption(`${run.key} : ${target.reason}`);
  const {
    blockedReason: _reason,
    phaseBeforeBlock: _before,
    blockedByCi: _byCi,
    blockedNeedsInfo: _needsInfo,
    blockedAt: _blockedAt,
    resumeRequest: _request,
    pause: _pause,
    reviewSkipped: _skipped,
    ciAccepted: _accepted,
    pendingRebaseReview: _rebase,
    deliverySteps: _delivery,
    reuseStart: _reuseStart,
    ...rest
  } = previous;
  const toCi = from === "ci";
  run.begin({
    ...rest,
    phase: target.phase,
    resumeCount: previous.resumeCount + 1,
    counters: { testFix: 0, review: 0, ci: 0 },
    startedAt: run.now().toISOString(),
    activeMs: 0,
    ciRetriedShas: [],
    ciGreenSha: undefined,
    ciNoRunnerPipelineUrl: undefined,
    ...(toCi ? {} : { proofs: [], nits: [], reviewedSha: undefined, proofsStale: undefined, flakyJobs: [] }),
    ...(from === "analyse" ? { pickupCommented: false } : {}),
    ...(target.phase === "picked" ? { recreateWorktree: true } : {}),
    ...withGuidance(previous.guidance, guidance),
  });
  log.info({ ticket: run.key, from, phase: target.phase }, `${run.key} : reprise depuis « ${from} »`);
  await run.save();
  if (target.phase !== "picked") await ensureWorktree(run);
}

/** `skip review` : le HEAD actuel est tenu pour relu, la boucle de review n'est pas rejouée. */
export async function resumeSkippingReview(run: TicketRun, previous: TicketState): Promise<void> {
  if (!canSkipReview(previous))
    throw new InvalidRunOption(`${run.key} : « skip review » ne s'applique qu'entre les tests verts et la livraison.`);
  const {
    blockedReason: _reason,
    blockedAt: _blockedAt,
    phaseBeforeBlock: _before,
    blockedByCi: _byCi,
    blockedNeedsInfo: _needsInfo,
    resumeRequest: _request,
    pause: _pause,
    pendingRebaseReview: _rebase,
    ...rest
  } = previous;
  const reached = previous.phase === "blocked" ? (previous.phaseBeforeBlock ?? "picked") : previous.phase;
  const reachedIndex = TICKET_PHASES.indexOf(reached as (typeof TICKET_PHASES)[number]);
  run.begin({
    ...rest,
    phase: reachedIndex < TICKET_PHASES.indexOf("reviewed") ? "reviewed" : reached,
    counters: { ...previous.counters, review: 0 },
    proofsStale: false,
    reviewSkipped: true,
  });
  await ensureWorktree(run);
  run.state.reviewedSha = await run.deps.git.headSha(run.wt);
  log.warn({ ticket: run.key }, `${run.key} : review sautée sur demande`);
  await run.save();
}

/** Reprise d'un ticket interrompu ou en pause : retire la demande et la pause, ajoute la consigne. */
export async function clearRequests(run: TicketRun, guidance?: string): Promise<void> {
  const { resumeRequest: _request, pause: _pause, ...rest } = run.state;
  const options = run.state.options && run.state.pause?.reason === "plan" ? { ...run.state.options, plan: false } : run.state.options;
  run.begin({ ...rest, ...(options ? { options } : {}), ...withGuidance(run.state.guidance, guidance) });
  await run.save();
}

/** Retouche d'une MR livrée : compteurs et durée à zéro, la retouche est gardée dans l'état jusqu'à sa livraison. */
export async function startRework(run: TicketRun, previous: TicketState, guidance?: string): Promise<void> {
  const {
    blockedReason: _reason,
    phaseBeforeBlock: _before,
    blockedByCi: _byCi,
    blockedNeedsInfo: _needsInfo,
    blockedAt: _blockedAt,
    resumeRequest: _request,
    pause: _pause,
    ...rest
  } = previous;
  run.begin({
    ...rest,
    phase: "finalized",
    resumeCount: previous.resumeCount + 1,
    counters: { testFix: 0, review: 0, ci: 0 },
    startedAt: run.now().toISOString(),
    activeMs: 0,
    ciRetriedShas: [],
    ciAccepted: undefined,
    rework: { guidance: guidance ?? previous.rework?.guidance },
  });
  log.info({ ticket: run.key, mr: run.state.mrUrl }, `${run.key} : retouches de la MR demandées`);
  await run.save();
}

/** Options demandées par commande avant la prise en charge (`/saver plan` sur un ticket en file). */
async function takePendingOptions(run: TicketRun): Promise<TicketState["options"] | undefined> {
  try {
    return (await run.deps.commandStore?.load(run.key))?.pending;
  } catch (err) {
    log.warn({ err, ticket: run.key }, "Lecture des options en attente impossible");
    return undefined;
  }
}

async function clearPendingOptions(run: TicketRun): Promise<void> {
  const store = run.deps.commandStore;
  if (!store) return;
  try {
    const { pending: _pending, ...rest } = await store.load(run.key);
    await store.save(run.key, rest);
  } catch (err) {
    log.warn({ err, ticket: run.key }, "Effacement des options en attente impossible");
  }
}

/** Consignes de l'état, complétées de `added` (les plus récentes d'abord conservées si trop nombreuses). */
function withGuidance(previous: string[] | undefined, added: string | undefined): { guidance?: string[] } {
  if (!added) return previous ? { guidance: previous } : {};
  return { guidance: [...(previous ?? []), added].slice(-MAX_GUIDANCE) };
}
