/**
 * Précédents de l'analyse (ADR, amendement 14) : de leur classement à la solution reprise par le code.
 *
 * - `settlePrecedents`, après l'analyse : un précédent désigné explicitement par le ticket devient `same-fix` sans
 *   vérification ; ceux dont l'analyse doute passent par une session de vérification ciblée (étape facultative du
 *   niveau d'effort), sinon restent du contexte. Le diff des précédents `same-fix` devient `analysis.reuse`, transmis
 *   aux phases de code et à la review.
 * - `abandonReuse`, dans la boucle des tests locaux : si les tests ne passent pas avec la solution reprise, elle
 *   redevient du contexte, le code revient au point de départ de l'implémentation et celle-ci repart de zéro.
 */
import { AgentRunError, type AnalysisResult, type Precedent } from "../contracts.js";
import { reuseAbandonedComment } from "../domain/comments.js";
import { log } from "../log.js";
import { buildPrecedentCheckPrompt, precedentDiffText } from "../phases/prompts.js";
import { PrecedentCheckOutput } from "../phases/schemas.js";
import type { TicketRun } from "./run.js";
import { errorMessage, shortFact } from "./util.js";

const SHA = /^[0-9a-f]{7,40}$/i;

/** Fixe le niveau final des précédents et la solution à reprendre. Modifie `analysis` en place. */
export async function settlePrecedents(run: TicketRun, analysis: AnalysisResult, previous?: AnalysisResult): Promise<void> {
  // Une solution déjà écartée sur ce ticket (les tests ne passaient pas) n'est pas reprise une seconde fois.
  const abandoned = new Set(previous?.reuseAbandoned?.refs ?? []);
  if (previous?.reuseAbandoned) analysis.reuseAbandoned = previous.reuseAbandoned;
  for (const p of analysis.precedents) {
    if (abandoned.has(p.ref) && (p.match === "same-fix" || p.match === "doubt")) p.match = "context";
    else if (p.explicit && p.match !== "same-fix") p.match = "same-fix";
  }

  const diffs = new Map<Precedent, { title: string; diff: string }[]>();
  const doubts = analysis.precedents.filter((p) => p.match === "doubt");
  if (doubts.length > 0) await checkDoubts(run, analysis, doubts, diffs);

  const sure = analysis.precedents.filter((p) => p.match === "same-fix");
  if (sure.length === 0) return;
  const parts: { title: string; diff: string }[] = [];
  for (const p of sure) parts.push(...(diffs.get(p) ?? (await solutionDiffs(run, p))));
  analysis.reuse = { refs: sure.map((p) => p.ref), diff: precedentDiffText(parts) };
}

/** Vérification ciblée des précédents douteux ; sans elle (niveau d'effort, échec de la session), ils restent du contexte. */
async function checkDoubts(
  run: TicketRun,
  analysis: AnalysisResult,
  doubts: Precedent[],
  diffs: Map<Precedent, { title: string; diff: string }[]>,
): Promise<void> {
  const toContext = () => {
    for (const p of doubts) p.match = "context";
  };
  if (!run.effort.steps.precedentCheck) {
    log.info(
      { ticket: run.key },
      `Vérification des précédents coupée au niveau ${run.effort.level} : ${doubts.length} précédent(s) gardé(s) en contexte`,
    );
    toContext();
    return;
  }
  const toCheck = [];
  for (const p of doubts) {
    const parts = await solutionDiffs(run, p);
    diffs.set(p, parts);
    toCheck.push({ precedent: p, diff: precedentDiffText(parts) });
  }
  const ticket = await run.ticketContext();
  let out: PrecedentCheckOutput;
  try {
    const res = await run.runAgent(
      "precedent-check",
      PrecedentCheckOutput,
      buildPrecedentCheckPrompt({ ticket, analysis, toCheck }),
      (o) => o.verdicts.map((v) => shortFact(`${v.ref} → ${v.match} : ${v.why}`)),
      { ticketType: analysis.type },
    );
    out = res.output;
  } catch (err) {
    if ((err instanceof AgentRunError && err.reason === "aborted") || run.stopSignal?.aborted) throw err;
    log.warn({ err, ticket: run.key }, `Vérification des précédents impossible (${errorMessage(err)}) : ils restent du contexte`);
    toContext();
    return;
  }
  let confirmed = false;
  for (const p of doubts) {
    const verdict = out.verdicts.find((v) => v.ref.trim() === p.ref.trim());
    p.match = verdict?.match ?? "context";
    if (verdict && verdict.why.trim() !== "") p.why = verdict.why;
    if (p.match === "same-fix") confirmed = true;
  }
  if (confirmed && out.plan.length > 0) analysis.plan = out.plan;
}

/** Diff de chaque MR et commit qui porte la solution d'un précédent, lu par l'orchestrateur. */
async function solutionDiffs(run: TicketRun, p: Precedent): Promise<{ title: string; diff: string }[]> {
  const mrs = [...p.mrs];
  const commits = p.commits.filter((c) => SHA.test(c));
  // Référence directe à une MR ou à un commit sans source déclarée.
  const ref = p.ref.trim();
  if (mrs.length === 0 && commits.length === 0) {
    const mr = /^!(\d+)$/.exec(ref);
    if (mr) mrs.push(Number(mr[1]));
    else if (SHA.test(ref)) commits.push(ref);
  }
  const parts: { title: string; diff: string }[] = [];
  for (const mr of mrs) {
    const title = `${p.ref} : ${run.terms.mr} ${run.terms.mrRef}${mr}`;
    try {
      parts.push({ title, diff: await run.deps.gitlab.mrDiff(run.project.id, mr) });
    } catch (err) {
      log.warn({ err, ticket: run.key, mr }, `Diff de la ${run.terms.mr} ${run.terms.mrRef}${mr} illisible`);
      parts.push({ title, diff: `(diff indisponible : ${errorMessage(err)})` });
    }
  }
  for (const sha of commits) {
    const title = `${p.ref} : commit ${sha}`;
    try {
      parts.push({ title, diff: await run.deps.git.diffRange(run.wt, `${sha}^`, sha) });
    } catch (err) {
      log.warn({ err, ticket: run.key, sha }, `Diff du commit ${sha} illisible`);
      parts.push({ title, diff: `(diff indisponible : ${errorMessage(err)})` });
    }
  }
  return parts;
}

/** Point de départ de l'implémentation, si elle reprend une solution : de quoi repartir de zéro. */
export async function markReuseStart(run: TicketRun): Promise<void> {
  if (run.analysis().reuse) {
    run.state.reuseStart = { sha: await run.deps.git.headSha(run.wt), tests: structuredClone(run.state.tests) };
  } else {
    delete run.state.reuseStart;
  }
  await run.save();
}

/** La boucle des tests qui suit l'implémentation peut écarter la solution reprise au lieu de bloquer. */
export function canAbandonReuse(run: TicketRun): boolean {
  const { state } = run;
  return state.phase === "implemented" && state.analysis?.reuse !== undefined && state.reuseStart !== undefined;
}

/**
 * Écarte la solution reprise : précédents en contexte, code et tests déclarés remis au point de départ de
 * l'implémentation, compteur test/fix remis à zéro. L'appelant relance l'implémentation.
 */
export async function abandonReuse(run: TicketRun, reason: string): Promise<void> {
  const { state } = run;
  const analysis = run.analysis();
  const reuse = analysis.reuse;
  const start = state.reuseStart;
  if (!reuse || !start) throw new Error("aucune solution de précédent à écarter");
  for (const p of analysis.precedents) if (reuse.refs.includes(p.ref) && p.match === "same-fix") p.match = "context";
  delete analysis.reuse;
  analysis.reuseAbandoned = { refs: reuse.refs, reason };
  state.tests = start.tests;
  delete state.reuseStart;
  state.counters.testFix = 0;
  await run.save();
  log.warn(
    { ticket: run.key, refs: reuse.refs },
    `Solution de ${reuse.refs.join(", ")} écartée (${reason}) : l'implémentation repart de zéro`,
  );
  try {
    await run.deps.gitlab.comment(run.project.id, run.iid, reuseAbandonedComment(reuse.refs, reason));
  } catch (err) {
    log.warn({ err, ticket: run.key }, `Commentaire de la solution écartée impossible (${errorMessage(err)})`);
  }
  await run.deps.git.restoreTree(run.wt, start.sha);
  await run.commit(`revert: écarte la solution de ${reuse.refs.join(", ")} (#${run.iid})`);
}
