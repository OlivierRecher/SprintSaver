/**
 * CI d'un dépôt GitHub (ADR, amendement 12) : les runs GitHub Actions d'un commit, vus comme un seul pipeline au
 * sens du moteur (contracts.ts).
 *
 * - **Pipeline d'un commit** : tous les runs dont `head_sha` est ce commit (push, pull_request, etc.), un par
 *   workflow et par événement. Son id est celui du premier run (stable quand d'autres runs apparaissent), son
 *   adresse la page des checks du commit (ou celle du run s'il est seul).
 * - **Fin** : tous les runs terminés, constaté sur deux relevés consécutifs identiques. Un workflow déclenché par
 *   l'ouverture de la PR peut apparaître après qu'un premier run a fini : un seul relevé conclurait trop tôt.
 * - **Aucun pipeline** : aucun workflow actif dans le dépôt (réponse immédiate), ou aucun run apparu dans le délai.
 * - **Jobs en échec** : conclusion failure, timed_out ou startup_failure, dans les runs en échec seulement (un job
 *   `continue-on-error` en échec laisse son run vert : c'est l'équivalent d'un `allow_failure`). Nommés
 *   « <workflow> › <job> » pour que la comparaison avec la branche par défaut ne confonde pas deux workflows. Un run
 *   en échec sans job (workflow invalide) est rendu lui-même.
 * - **Relance** : `rerun-failed-jobs` une fois par run concerné, puis attente d'une nouvelle tentative terminée.
 * - **Sans runner** : non détecté (GitHub ne signale pas un job qu'aucun runner ne peut prendre) ; le plafond
 *   d'attente de la CI s'applique.
 */
import type { Job, Pipeline, PipelineOutcome } from "../contracts.js";
import { log } from "../log.js";
import { tail } from "../gitlab/util.js";
import type { GitHubRest } from "./rest.js";
import { aggregateRunStatus, cleanActionsLog, dedupeRuns, FAILED_CONCLUSIONS, isPullRequestEvent, type RawRun } from "./util.js";

interface RawActionsJob {
  id: number;
  run_id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
}

/** Job renvoyé par cette implémentation : compatible avec `Job`, avec le run qui le porte (relance). */
export type GitHubJob = Job & { runId: number };

export const DEFAULT_POLL_MS = 20_000;
export const DEFAULT_APPEAR_TIMEOUT_MS = 3 * 60_000;
export const DEFAULT_JOB_LOG_CHARS = 20_000;
/** Runs de la branche par défaut examinés pour trouver son dernier pipeline terminé. */
const BASE_RUNS_WINDOW = 50;

const FINISHED_FOR_BASE = new Set(["success", "failed", "canceled"]);

export class GitHubActions {
  constructor(
    private readonly rest: GitHubRest,
    /** `owner/repo` d'un id de dépôt. */
    private readonly repoOf: (projectId: number) => Promise<string>,
  ) {}

  private async runsForSha(repo: string, sha: string): Promise<RawRun[]> {
    const runs = await this.rest.paginate<RawRun>(
      `/repos/${repo}/actions/runs`,
      { head_sha: sha },
      3,
      (b) => (b as { workflow_runs?: RawRun[] }).workflow_runs ?? [],
    );
    return dedupeRuns(runs.filter((r) => r.head_sha === sha));
  }

  /** Le dépôt a-t-il au moins un workflow actif ? Dans le doute (erreur), oui. */
  private async hasActiveWorkflows(repo: string): Promise<boolean> {
    try {
      const res = await this.rest.get<{ total_count: number; workflows?: { state: string }[] }>(`/repos/${repo}/actions/workflows`, {
        per_page: 100,
      });
      const listed = res.workflows ?? [];
      // Plus de 100 workflows : la première page ne dit pas tout, on suppose qu'il y en a d'actifs.
      return listed.some((w) => w.state === "active") || res.total_count > listed.length;
    } catch (err) {
      log.debug({ repo, err: errMsg(err) }, "Workflows du dépôt illisibles");
      return true;
    }
  }

  private pipelineOf(repo: string, sha: string, branch: string, runs: RawRun[]): Pipeline {
    const only = runs.length === 1 ? runs[0] : undefined;
    return {
      id: Math.min(...runs.map((r) => r.id)),
      status: aggregateRunStatus(runs),
      sha,
      ref: branch,
      webUrl: only?.html_url ?? `${this.rest.webUrl}/${repo}/commit/${sha}/checks`,
    };
  }

  private async failedJobsOf(repo: string, runs: RawRun[]): Promise<GitHubJob[]> {
    const jobs: GitHubJob[] = [];
    for (const run of runs.filter((r) => FAILED_CONCLUSIONS.has(r.conclusion ?? ""))) {
      const workflow = run.name ?? `workflow ${run.workflow_id}`;
      let raw: RawActionsJob[] = [];
      try {
        raw = await this.rest.paginate<RawActionsJob>(
          `/repos/${repo}/actions/runs/${run.id}/jobs`,
          { filter: "latest" },
          5,
          (b) => (b as { jobs?: RawActionsJob[] }).jobs ?? [],
        );
      } catch (err) {
        log.warn({ repo, run: run.id, err: errMsg(err) }, "Jobs du run illisibles");
      }
      const failed = raw.filter((j) => FAILED_CONCLUSIONS.has(j.conclusion ?? ""));
      if (failed.length === 0) {
        jobs.push({
          id: run.id,
          runId: run.id,
          name: workflow,
          stage: workflow,
          status: "failed",
          webUrl: run.html_url,
          allowFailure: false,
        });
        continue;
      }
      for (const j of failed) {
        jobs.push({
          id: j.id,
          runId: run.id,
          name: `${workflow} › ${j.name}`,
          stage: workflow,
          status: "failed",
          webUrl: j.html_url ?? run.html_url,
          allowFailure: false,
        });
      }
    }
    return jobs;
  }

  private async outcomeFor(repo: string, pipeline: Pipeline, runs: RawRun[]): Promise<PipelineOutcome> {
    switch (pipeline.status) {
      case "failed":
        return { kind: "failed", pipeline, failedJobs: await this.failedJobsOf(repo, runs) };
      case "canceled":
        return { kind: "canceled", pipeline };
      default:
        return { kind: "success", pipeline };
    }
  }

  /** Attend que tous les runs du commit soient terminés (deux relevés identiques), jusqu'à la deadline. */
  private async settle(
    repo: string,
    sha: string,
    branch: string,
    deadline: number,
    pollMs: number,
    first?: RawRun[],
  ): Promise<PipelineOutcome> {
    let runs = first ?? (await this.runsForSha(repo, sha));
    let lastFinal: string | undefined;
    for (;;) {
      const pipeline = this.pipelineOf(repo, sha, branch, runs);
      const final = !["pending", "running"].includes(pipeline.status);
      const signature = runs.map((r) => `${r.id}:${r.run_attempt ?? 1}:${r.status}:${r.conclusion}`).join(",");
      if (final && signature === lastFinal) return this.outcomeFor(repo, pipeline, runs);
      lastFinal = final ? signature : undefined;
      if (this.rest.now() >= deadline) return { kind: "timeout", pipeline };
      await this.rest.sleep(pollMs);
      const fresh = await this.runsForSha(repo, sha);
      if (fresh.length > 0) runs = fresh;
    }
  }

  async waitForPipeline(input: {
    projectId: number;
    sha: string;
    branch: string;
    timeoutMs: number;
    pollMs?: number;
    appearTimeoutMs?: number;
  }): Promise<PipelineOutcome> {
    const repo = await this.repoOf(input.projectId);
    const pollMs = input.pollMs ?? DEFAULT_POLL_MS;
    const start = this.rest.now();
    const deadline = start + input.timeoutMs;
    const appearDeadline = start + (input.appearTimeoutMs ?? DEFAULT_APPEAR_TIMEOUT_MS);
    let checkedWorkflows = false;
    for (;;) {
      const runs = await this.runsForSha(repo, input.sha);
      if (runs.length > 0) return this.settle(repo, input.sha, input.branch, deadline, pollMs, runs);
      if (!checkedWorkflows) {
        checkedWorkflows = true;
        if (!(await this.hasActiveWorkflows(repo))) return { kind: "none" };
      }
      const now = this.rest.now();
      if (now >= deadline) return { kind: "timeout" };
      if (now >= appearDeadline) return { kind: "none" };
      await this.rest.sleep(pollMs);
    }
  }

  /**
   * Relance les jobs en échec (un `rerun-failed-jobs` par run) puis attend une nouvelle tentative terminée de chaque
   * run relancé, et rend l'état de tout le commit. On ne conclut jamais sur la tentative d'avant la relance.
   */
  async retryJobsAndWait(input: {
    projectId: number;
    pipeline: Pipeline;
    jobs: Job[];
    timeoutMs: number;
    pollMs?: number;
  }): Promise<PipelineOutcome> {
    const repo = await this.repoOf(input.projectId);
    const pollMs = input.pollMs ?? DEFAULT_POLL_MS;
    const deadline = this.rest.now() + input.timeoutMs;
    const { sha, ref } = input.pipeline;

    const runIds = new Set<number>();
    for (const job of input.jobs as Partial<GitHubJob>[]) {
      if (typeof job.runId === "number") runIds.add(job.runId);
      else if (typeof job.id === "number") {
        try {
          runIds.add((await this.rest.get<RawActionsJob>(`/repos/${repo}/actions/jobs/${job.id}`)).run_id);
        } catch (err) {
          log.warn({ repo, job: job.id, err: errMsg(err) }, "Run du job introuvable");
        }
      }
    }
    const attempts = new Map<number, number>();
    for (const runId of runIds) {
      try {
        const run = await this.rest.get<RawRun>(`/repos/${repo}/actions/runs/${runId}`);
        await this.rest.post(`/repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`);
        attempts.set(runId, run.run_attempt ?? 1);
      } catch (err) {
        log.warn({ repo, run: runId, err: errMsg(err) }, "Relance des jobs impossible");
      }
    }
    if (attempts.size === 0) return this.settle(repo, sha, ref, deadline, pollMs);

    let first = true;
    for (;;) {
      // Laisse au run le temps de repartir avant le premier relevé.
      await this.rest.sleep(first ? Math.min(pollMs, 5_000) : pollMs);
      first = false;
      let done = true;
      for (const [runId, before] of attempts) {
        const run = await this.rest.get<RawRun>(`/repos/${repo}/actions/runs/${runId}`);
        if ((run.run_attempt ?? 1) <= before || run.status !== "completed") done = false;
      }
      if (done) {
        const runs = await this.runsForSha(repo, sha);
        const pipeline = this.pipelineOf(repo, sha, ref, runs);
        if (pipeline.status !== "pending" && pipeline.status !== "running") return this.outcomeFor(repo, pipeline, runs);
      }
      if (this.rest.now() >= deadline) {
        const runs = await this.runsForSha(repo, sha);
        return { kind: "timeout", pipeline: this.pipelineOf(repo, sha, ref, runs) };
      }
    }
  }

  /** Runs du dernier commit de `ref` dont la CI est terminée (succès, échec ou annulation), hors runs de PR. */
  private async latestFinishedRuns(repo: string, ref: string): Promise<{ sha: string; runs: RawRun[] } | null> {
    const res = await this.rest.get<{ workflow_runs?: RawRun[] }>(`/repos/${repo}/actions/runs`, {
      branch: ref,
      per_page: BASE_RUNS_WINDOW,
    });
    const bySha = new Map<string, RawRun[]>();
    for (const r of res.workflow_runs ?? []) {
      if (isPullRequestEvent(r.event) || (r.head_branch && r.head_branch !== ref)) continue;
      const list = bySha.get(r.head_sha) ?? [];
      list.push(r);
      bySha.set(r.head_sha, list);
    }
    // Ordre d'insertion : du commit le plus récent au plus ancien (l'API trie les runs du plus récent au plus ancien).
    for (const [sha, list] of bySha) {
      const runs = dedupeRuns(list);
      if (FINISHED_FOR_BASE.has(aggregateRunStatus(runs))) return { sha, runs };
    }
    return null;
  }

  async latestFinishedPipeline(projectId: number, ref: string): Promise<Pipeline | null> {
    const repo = await this.repoOf(projectId);
    const found = await this.latestFinishedRuns(repo, ref);
    return found ? this.pipelineOf(repo, found.sha, ref, found.runs) : null;
  }

  /** Jobs en échec du pipeline dont `pipelineId` est un run (le premier, tel que rendu par `latestFinishedPipeline`). */
  async pipelineFailedJobs(projectId: number, pipelineId: number): Promise<Job[]> {
    const repo = await this.repoOf(projectId);
    const run = await this.rest.get<RawRun>(`/repos/${repo}/actions/runs/${pipelineId}`);
    let runs = await this.runsForSha(repo, run.head_sha);
    if (!isPullRequestEvent(run.event)) runs = runs.filter((r) => !isPullRequestEvent(r.event));
    return this.failedJobsOf(repo, runs.length > 0 ? runs : [run]);
  }

  async jobLog(projectId: number, jobId: number, maxChars = DEFAULT_JOB_LOG_CHARS): Promise<string> {
    const repo = await this.repoOf(projectId);
    // Redirection vers une URL signée : fetch la suit (sans l'en-tête Authorization, retiré d'une origine à l'autre).
    const raw = await this.rest.text(`/repos/${repo}/actions/jobs/${jobId}/logs`);
    return tail(cleanActionsLog(raw), maxChars);
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
