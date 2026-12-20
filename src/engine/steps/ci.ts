/**
 * Étape « ci_green » : boucle CI (ADR § 7.6, amendement 6). Jobs en échec aussi sur la base (blocage sans
 * relance), relance unique des jobs, base cassée, ci-fix, re-review du delta.
 *
 * Chaque itération commence par relire ce qui ne l'a pas été (`ensureReviewed` : correctif commité puis crash
 * avant la fin de sa review, ou preuves périmées), puis pousse la branche : un correctif commité mais pas poussé
 * avant un crash l'est à la reprise, sinon on attendrait un pipeline sur un sha absent du remote. « Aucun
 * pipeline » ne vaut « pas de CI » que si aucun pipeline n'a jamais été vu pour ce ticket (`ciSeen`) ; sinon
 * c'est un blocage. Un pipeline en attente faute de runner (`no-runner`) saute la CI : le sha est accepté et la
 * MR le signale.
 */
import type { Job, Pipeline, PipelineOutcome } from "../../contracts.js";
import type { JobLogExcerpt } from "../../domain/comments.js";
import { FixOutput } from "../../phases/schemas.js";
import { buildCiFixPrompt, MAX_LOG_CHARS } from "../../phases/prompts.js";
import { log } from "../../log.js";
import { usefulExcerpt } from "../../output-excerpt.js";
import { BLOCK_LOG_EXCERPT_CHARS, TicketBlocked } from "../errors.js";
import { fixFacts } from "../facts.js";
import type { TicketRun } from "../run.js";
import { errorMessage, shortFact } from "../util.js";
import { pushBranch } from "./push.js";
import { ensureReviewed, reviewLoop } from "./review.js";
import { ensureLocalTestsGreen } from "./tests.js";

/** Extrait du log d'un job CI dans le résumé de phase lu par la rétro. */
const FACT_LOG_EXCERPT_CHARS = 500;

export async function ciLoop(run: TicketRun): Promise<void> {
  const { git, gitlab } = run.deps;
  const { project, state, limits } = run;
  const timeoutMs = limits.ciTimeoutMin * 60_000;
  for (;;) {
    run.checkDeadline();
    // Reprise après une interruption entre le commit d'un correctif et la fin de sa review : relu (et
    // preuves refaites) avant d'être poussé.
    await ensureReviewed(run);
    await pushBranch(run);
    const sha = await git.headSha(run.wt);
    if (run.acceptCi) return markCiGreen(run, sha, { accepted: true });
    let outcome = await waitCi(run, sha, "wait", () =>
      gitlab.waitForPipeline({ project, sha, branch: state.branch, mrIid: state.mrIid, timeoutMs }),
    );
    if (outcome.kind !== "none" && !state.ciSeen) {
      state.ciSeen = true;
      await run.save();
    }
    if (outcome.kind === "success") return markCiGreen(run, sha);
    if (outcome.kind === "no-runner") return skipCiNoRunner(run, sha, outcome.pipeline);
    if (outcome.kind === "none") {
      if (state.ciSeen) {
        throw new TicketBlocked({
          kind: "generic",
          reason: `pipeline introuvable pour ${sha.slice(0, 8)}`,
          details: [
            `Aucun pipeline n'est apparu pour le commit ${sha} de \`${state.branch}\`, alors que la CI a déjà tourné pour ce ticket.`,
            "Vérifiez que la branche est bien poussée et que la CI n'est pas désactivée ou filtrée pour ce commit.",
          ],
        });
      }
      log.info({ ticket: run.key, sha }, "Aucun pipeline pour ce commit : pas de CI à attendre");
      return markCiGreen(run, sha);
    }
    if (outcome.kind === "timeout" || outcome.kind === "canceled") throw ciStopped(outcome, limits.ciTimeoutMin);

    const retried = state.ciRetriedShas ?? [];
    if (!retried.includes(sha)) {
      // Avant la relance : des jobs qui échouent aussi sur la base ne seront pas réparés par une relance.
      const shared = await failuresSharedWithBase(run, outcome.failedJobs);
      if (shared) {
        log.info(
          { ticket: run.key, jobs: shared.jobs, pipeline: shared.pipeline.webUrl },
          `Jobs en échec aussi sur ${project.defaultBranch} : pas de relance`,
        );
        throw await baseCiBlocked(run, shared.pipeline, outcome.failedJobs, shared.jobs);
      }
      state.ciRetriedShas = [...retried, sha];
      await run.save();
      const failed = outcome;
      const retry = await waitCi(run, sha, "retry", () =>
        gitlab.retryJobsAndWait({ project, pipeline: failed.pipeline, jobs: failed.failedJobs, timeoutMs }),
      );
      if (retry.kind === "success") {
        const names = failed.failedJobs.map((j) => j.name);
        state.flakyJobs = [...new Set([...state.flakyJobs, ...names])];
        log.info({ ticket: run.key, jobs: names }, "Jobs instables : verts après relance");
        return markCiGreen(run, sha);
      }
      if (retry.kind === "no-runner") return skipCiNoRunner(run, sha, retry.pipeline);
      if (retry.kind === "timeout" || retry.kind === "canceled") throw ciStopped(retry, limits.ciTimeoutMin);
      if (retry.kind === "failed") outcome = retry;
    }

    const base = await gitlab.latestFinishedPipeline(project.id, project.defaultBranch);
    if (base?.status === "failed") throw await baseCiBlocked(run, base, outcome.failedJobs);

    state.counters.ci += 1;
    await run.save();
    if (state.counters.ci > limits.ci) {
      throw new TicketBlocked({
        kind: "generic",
        limit: true,
        reason: `plafond d'itérations CI atteint (${limits.ci})`,
        details: [`Pipeline : ${outcome.pipeline.webUrl}`, `Jobs en échec : ${outcome.failedJobs.map((j) => j.name).join(", ")}`],
        jobs: await jobExcerpts(run, outcome.failedJobs),
        ci: true,
      });
    }

    const jobs = (await failedJobLogs(run, outcome.failedJobs)).map(({ job, log: jobLog }) => ({
      name: job.name,
      stage: job.stage,
      webUrl: job.webUrl,
      log: jobLog,
    }));
    const ticket = await run.ticketContext();
    const fix = await run.runAgent(
      "ci-fix",
      FixOutput,
      buildCiFixPrompt({
        ticket,
        analysis: run.analysis(),
        tests: state.tests,
        pipelineUrl: outcome.pipeline.webUrl,
        jobs,
        iteration: state.counters.ci,
      }),
      fixFacts,
    );
    run.adoptAdjustedTests(fix.output.testsAdjusted);
    await run.save();
    await run.commit(`fix(ci): corrige la CI (#${run.iid})`);
    await ensureLocalTestsGreen(run);
    await reviewLoop(run, "delta");
    // Le push est fait au début de l'itération suivante.
  }
}

async function waitCi(run: TicketRun, sha: string, kind: "wait" | "retry", wait: () => Promise<PipelineOutcome>): Promise<PipelineOutcome> {
  const startedAt = run.now();
  const t0 = Date.now();
  const outcome = await wait();
  const durationMs = Date.now() - t0;
  const failedJobs = outcome.kind === "failed" ? outcome.failedJobs.map((j) => j.name) : [];
  // Extrait d'erreur de chaque job en échec : la rétro distingue ainsi une panne d'infrastructure d'une
  // commande locale incomplète.
  const logFacts =
    outcome.kind === "failed"
      ? (await failedJobLogs(run, outcome.failedJobs)).map(({ job, log: jobLog }) =>
          shortFact(
            `log de ${job.name} : ${usefulExcerpt(jobLog, FACT_LOG_EXCERPT_CHARS, 8).split("\n").join(" | ")}`,
            FACT_LOG_EXCERPT_CHARS + 100,
          ),
        )
      : [];
  await run.record({
    phase: "ci",
    iteration: run.nextIteration("ci"),
    startedAt: startedAt.toISOString(),
    durationMs,
    outcome:
      outcome.kind === "success" || outcome.kind === "none" || outcome.kind === "no-runner"
        ? "ok"
        : outcome.kind === "failed"
          ? "retry"
          : "blocked",
    facts: [
      `${kind === "retry" ? "relance des jobs en échec" : "pipeline"} sur ${sha.slice(0, 8)} : ${outcome.kind}`,
      ...(failedJobs.length > 0 ? [shortFact(`jobs en échec : ${failedJobs.join(", ")}`, 400)] : []),
      ...logFacts,
    ],
  });
  return outcome;
}

/** Logs des jobs en échec, lus une seule fois par job. Un log illisible est remplacé par la raison. */
async function failedJobLogs(run: TicketRun, jobs: Job[]): Promise<{ job: Job; log: string }[]> {
  const out: { job: Job; log: string }[] = [];
  for (const job of jobs) {
    // Job d'un pipeline enfant d'un autre projet : son log est dans ce projet-là.
    const projectId = job.projectId ?? run.project.id;
    const key = `${projectId}:${job.id}`;
    let jobLog = run.jobLogs.get(key);
    if (jobLog === undefined) {
      try {
        jobLog = await run.deps.gitlab.jobLog(projectId, job.id, MAX_LOG_CHARS);
      } catch (err) {
        jobLog = `(log indisponible : ${errorMessage(err)})`;
      }
      run.jobLogs.set(key, jobLog);
    }
    out.push({ job, log: jobLog });
  }
  return out;
}

/** Extraits de logs des jobs en échec, pour un commentaire de blocage. */
async function jobExcerpts(run: TicketRun, jobs: Job[]): Promise<JobLogExcerpt[]> {
  return (await failedJobLogs(run, jobs)).map(({ job, log: jobLog }) => ({
    name: job.name,
    webUrl: job.webUrl,
    excerpt: usefulExcerpt(jobLog, BLOCK_LOG_EXCERPT_CHARS, 15),
  }));
}

/**
 * Jobs en échec sur le ticket qui échouent aussi sur le dernier pipeline terminé de la branche par défaut.
 * Une relance de ces jobs échouerait presque sûrement, et la base rouge bloquerait ensuite le ticket : autant
 * couper avant (ADR § 7.6, amendement 6). `null` si la base est verte, sans job commun, ou illisible.
 */
async function failuresSharedWithBase(run: TicketRun, failed: Job[]): Promise<{ pipeline: Pipeline; jobs: string[] } | null> {
  const { gitlab } = run.deps;
  const base = await gitlab.latestFinishedPipeline(run.project.id, run.project.defaultBranch);
  if (base?.status !== "failed") return null;
  let baseFailed: Job[];
  try {
    baseFailed = await gitlab.pipelineFailedJobs(run.project.id, base.id);
  } catch (err) {
    log.warn({ ticket: run.key, pipeline: base.webUrl, err: errorMessage(err) }, "Jobs en échec de la base illisibles");
    return null;
  }
  const baseNames = new Set(baseFailed.map((j) => j.name));
  const shared = [...new Set(failed.map((j) => j.name).filter((name) => baseNames.has(name)))];
  return shared.length > 0 ? { pipeline: base, jobs: shared } : null;
}

async function baseCiBlocked(run: TicketRun, base: Pipeline, failed: Job[], sharedJobs?: string[]): Promise<TicketBlocked> {
  return new TicketBlocked({
    kind: "base-ci",
    reason: `CI de ${run.project.defaultBranch} cassée, indépendante du ticket`,
    pipelineUrl: base.webUrl,
    sharedJobs,
    jobs: await jobExcerpts(run, failed),
  });
}

async function markCiGreen(run: TicketRun, sha: string, opts: { noRunnerPipelineUrl?: string; accepted?: boolean } = {}): Promise<void> {
  run.state.ciGreenSha = sha;
  run.state.ciNoRunnerPipelineUrl = opts.noRunnerPipelineUrl;
  run.state.ciAccepted = opts.accepted || undefined;
  await run.save();
}

/** Pipeline en attente faute de runner : la CI est sautée, le sha accepté tel quel. */
async function skipCiNoRunner(run: TicketRun, sha: string, pipeline: Pipeline): Promise<void> {
  log.warn(
    { ticket: run.key, sha: sha.slice(0, 8), pipeline: pipeline.webUrl },
    "Pipeline en attente : aucun runner disponible, CI sautée",
  );
  return markCiGreen(run, sha, { noRunnerPipelineUrl: pipeline.webUrl });
}

function ciStopped(outcome: PipelineOutcome, timeoutMin: number): TicketBlocked {
  if (outcome.kind === "canceled") {
    return new TicketBlocked({
      kind: "generic",
      reason: "pipeline CI annulé",
      details: [`Pipeline : ${outcome.pipeline.webUrl}`],
      ci: true,
    });
  }
  const url = outcome.kind === "timeout" ? outcome.pipeline?.webUrl : undefined;
  return new TicketBlocked({
    kind: "generic",
    reason: `CI non terminée après ${timeoutMin} min`,
    details: url ? [`Pipeline : ${url}`] : [],
    ci: true,
  });
}
