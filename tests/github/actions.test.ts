import { describe, expect, it } from "vitest";
import type { Job, Pipeline } from "../../src/contracts.js";
import { GitHubActions } from "../../src/github/actions.js";
import { GitHubRest } from "../../src/github/rest.js";
import type { RawRun } from "../../src/github/util.js";
import { fakeFetch, type FakeRoute } from "../helpers/fake-fetch.js";

const SHA = "abc123";
const CHECKS = `https://github.com/acme/app/commit/${SHA}/checks`;

function setup(routes: FakeRoute[]) {
  const ff = fakeFetch(routes);
  const clock = { t: 0 };
  const sleeps: number[] = [];
  const rest = new GitHubRest("https://github.com", "gho_test", {
    fetch: ff.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.t += ms;
    },
    now: () => clock.t,
    retryDelayMs: 1,
  });
  const actions = new GitHubActions(rest, async (id) => {
    if (id !== 42) throw new Error(`dépôt inconnu ${id}`);
    return "acme/app";
  });
  const count = (method: string, path: string) => ff.calls.filter((c) => c.method === method && c.path === path).length;
  return { actions, calls: ff.calls, sleeps, clock, count };
}

const run = (id: number, extra: Partial<RawRun> = {}): RawRun => ({
  id,
  name: id === 10 ? "CI" : "Tests",
  workflow_id: id,
  head_sha: SHA,
  head_branch: "saver/1-feature",
  event: "push",
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/acme/app/actions/runs/${id}`,
  run_attempt: 1,
  ...extra,
});

/** Relevés successifs des runs du commit (le dernier se répète). */
function runsRoute(snapshots: RawRun[][]): FakeRoute {
  let i = 0;
  return {
    path: "/repos/acme/app/actions/runs",
    respond: () => {
      const snap = snapshots[Math.min(i++, snapshots.length - 1)]!;
      return { json: { total_count: snap.length, workflow_runs: snap } };
    },
  };
}

const activeWorkflows: FakeRoute = {
  path: "/repos/acme/app/actions/workflows",
  respond: { json: { total_count: 1, workflows: [{ state: "active" }] } },
};

const jobsRoute = (
  runId: number,
  jobs: { id: number; name: string; conclusion: string | null; html_url?: string | null }[],
): FakeRoute => ({
  path: `/repos/acme/app/actions/runs/${runId}/jobs`,
  respond: {
    json: {
      total_count: jobs.length,
      jobs: jobs.map((j) => ({
        run_id: runId,
        status: "completed",
        html_url: `https://github.com/acme/app/actions/runs/${runId}/job/${j.id}`,
        ...j,
      })),
    },
  },
});

const wait = (actions: GitHubActions, over: { timeoutMs?: number; pollMs?: number; appearTimeoutMs?: number } = {}) =>
  actions.waitForPipeline({ projectId: 42, sha: SHA, branch: "saver/1-feature", timeoutMs: 60_000, pollMs: 1000, ...over });

describe("GitHubActions.waitForPipeline", () => {
  it("runs terminés : conclut sur deux relevés identiques consécutifs ; un seul run donne son adresse", async () => {
    const { actions, calls, sleeps, count } = setup([runsRoute([[run(10)]])]);
    expect(await wait(actions)).toEqual({
      kind: "success",
      pipeline: { id: 10, status: "success", sha: SHA, ref: "saver/1-feature", webUrl: "https://github.com/acme/app/actions/runs/10" },
    });
    expect(count("GET", "/repos/acme/app/actions/runs")).toBe(2);
    expect(sleeps).toEqual([1000]);
    expect(calls[0]!.query.get("head_sha")).toBe(SHA);
  });

  it("un workflow apparu après la fin d'un premier run : attend sa fin et nomme les jobs en échec « <workflow> › <job> »", async () => {
    const { actions, calls } = setup([
      runsRoute([
        [run(10)],
        [run(10), run(11, { status: "in_progress", conclusion: null })],
        [run(10), run(11, { conclusion: "failure" })],
      ]),
      jobsRoute(11, [
        { id: 111, name: "unit", conclusion: "failure" },
        { id: 112, name: "lint", conclusion: "success" },
        { id: 113, name: "e2e", conclusion: "timed_out", html_url: null },
      ]),
    ]);
    const outcome = await wait(actions);
    expect(outcome).toEqual({
      kind: "failed",
      pipeline: { id: 10, status: "failed", sha: SHA, ref: "saver/1-feature", webUrl: CHECKS },
      failedJobs: [
        {
          id: 111,
          runId: 11,
          name: "Tests › unit",
          stage: "Tests",
          status: "failed",
          webUrl: "https://github.com/acme/app/actions/runs/11/job/111",
          allowFailure: false,
        },
        {
          id: 113,
          runId: 11,
          name: "Tests › e2e",
          stage: "Tests",
          status: "failed",
          webUrl: "https://github.com/acme/app/actions/runs/11",
          allowFailure: false,
        },
      ],
    });
    expect(calls.find((c) => c.path === "/repos/acme/app/actions/runs/11/jobs")!.query.get("filter")).toBe("latest");
  });

  it("run en échec sans job en échec (workflow invalide) : le run lui-même, nommé d'après son workflow", async () => {
    const { actions } = setup([runsRoute([[run(12, { name: null, workflow_id: 7, conclusion: "startup_failure" })]]), jobsRoute(12, [])]);
    const outcome = await wait(actions);
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" && outcome.failedJobs).toEqual([
      {
        id: 12,
        runId: 12,
        name: "workflow 7",
        stage: "workflow 7",
        status: "failed",
        webUrl: "https://github.com/acme/app/actions/runs/12",
        allowFailure: false,
      },
    ]);
  });

  it("un run par workflow et par événement (le plus récent), runs d'un autre commit ignorés", async () => {
    const { actions } = setup([
      runsRoute([
        [
          run(20, { workflow_id: 1, conclusion: "failure" }),
          run(25, { workflow_id: 1 }),
          run(30, { workflow_id: 2, head_sha: "other", conclusion: "failure" }),
        ],
      ]),
    ]);
    expect(await wait(actions)).toMatchObject({ kind: "success", pipeline: { id: 25, status: "success" } });
  });

  it("run annulé : canceled ; run en attente d'approbation : fin sans échec (success, statut manual)", async () => {
    const canceled = setup([runsRoute([[run(10), run(11, { conclusion: "cancelled" })]])]);
    expect(await wait(canceled.actions)).toMatchObject({ kind: "canceled", pipeline: { status: "canceled" } });
    const waiting = setup([runsRoute([[run(10), run(11, { status: "waiting", conclusion: null })]])]);
    expect(await wait(waiting.actions)).toMatchObject({ kind: "success", pipeline: { status: "manual" } });
  });

  it("aucun workflow actif dans le dépôt : none sans attendre", async () => {
    const { actions, sleeps } = setup([
      runsRoute([[]]),
      {
        path: "/repos/acme/app/actions/workflows",
        respond: { json: { total_count: 2, workflows: [{ state: "disabled_manually" }, { state: "disabled_inactivity" }] } },
      },
    ]);
    expect(await wait(actions)).toEqual({ kind: "none" });
    expect(sleeps).toEqual([]);
  });

  it("workflows actifs mais aucun run dans le délai d'apparition : none (workflows lus une seule fois)", async () => {
    const { actions, count, clock } = setup([runsRoute([[]]), activeWorkflows]);
    expect(await wait(actions, { appearTimeoutMs: 3000 })).toEqual({ kind: "none" });
    expect(clock.t).toBe(3000);
    expect(count("GET", "/repos/acme/app/actions/workflows")).toBe(1);
    expect(count("GET", "/repos/acme/app/actions/runs")).toBe(4);
  });

  it("plus de 100 workflows, ou workflows illisibles : on suppose qu'il y en a d'actifs", async () => {
    const many = setup([
      runsRoute([[], [run(10)]]),
      { path: "/repos/acme/app/actions/workflows", respond: { json: { total_count: 150, workflows: [{ state: "disabled_manually" }] } } },
    ]);
    expect((await wait(many.actions)).kind).toBe("success");

    const unreadable = setup([runsRoute([[]]), { path: "/repos/acme/app/actions/workflows", respond: { status: 403, text: "forbidden" } }]);
    expect(await wait(unreadable.actions, { timeoutMs: 2000 })).toEqual({ kind: "timeout" });
  });

  it("runs encore actifs à la deadline : timeout avec le pipeline en cours", async () => {
    const { actions } = setup([runsRoute([[run(10, { status: "in_progress", conclusion: null })]])]);
    expect(await wait(actions, { timeoutMs: 2500 })).toEqual({
      kind: "timeout",
      pipeline: { id: 10, status: "running", sha: SHA, ref: "saver/1-feature", webUrl: "https://github.com/acme/app/actions/runs/10" },
    });
  });
});

describe("GitHubActions.retryJobsAndWait", () => {
  const pipeline: Pipeline = { id: 10, status: "failed", sha: SHA, ref: "saver/1-feature", webUrl: CHECKS };

  /** Réponses successives de `GET /actions/runs/:id` (la dernière se répète). */
  const runRoute = (id: number, answers: RawRun[]): FakeRoute => {
    let i = 0;
    return { path: `/repos/acme/app/actions/runs/${id}`, respond: () => ({ json: answers[Math.min(i++, answers.length - 1)] }) };
  };

  it("une relance par run, puis attend une nouvelle tentative terminée avant de conclure", async () => {
    const { actions, count, sleeps } = setup([
      runRoute(11, [
        run(11, { conclusion: "failure" }),
        run(11, { conclusion: "failure" }), // relance pas encore prise en compte
        run(11, { run_attempt: 2, status: "in_progress", conclusion: null }),
        run(11, { run_attempt: 2 }),
      ]),
      { method: "POST", path: "/repos/acme/app/actions/runs/11/rerun-failed-jobs", respond: { status: 201 } },
      runsRoute([[run(10), run(11, { run_attempt: 2 })]]),
    ]);
    const jobs = [
      { id: 111, runId: 11, name: "Tests › unit" },
      { id: 113, runId: 11, name: "Tests › e2e" },
    ] as unknown as Job[];
    const outcome = await actions.retryJobsAndWait({ projectId: 42, pipeline, jobs, timeoutMs: 60_000, pollMs: 20_000 });
    expect(outcome).toMatchObject({ kind: "success", pipeline: { id: 10, status: "success", webUrl: CHECKS } });
    expect(count("POST", "/repos/acme/app/actions/runs/11/rerun-failed-jobs")).toBe(1);
    expect(sleeps).toEqual([5000, 20_000, 20_000]);
  });

  it("job sans runId (Job du port) : run retrouvé par l'API des jobs ; nouvel échec rendu avec ses jobs", async () => {
    const { actions, count } = setup([
      {
        path: "/repos/acme/app/actions/jobs/111",
        respond: { json: { id: 111, run_id: 11, name: "unit", status: "completed", conclusion: "failure" } },
      },
      runRoute(11, [run(11, { conclusion: "failure" }), run(11, { run_attempt: 2, conclusion: "failure" })]),
      { method: "POST", path: "/repos/acme/app/actions/runs/11/rerun-failed-jobs", respond: { status: 201 } },
      runsRoute([[run(10), run(11, { run_attempt: 2, conclusion: "failure" })]]),
      jobsRoute(11, [{ id: 211, name: "unit", conclusion: "failure" }]),
    ]);
    const jobs: Job[] = [{ id: 111, name: "Tests › unit", stage: "Tests", status: "failed", webUrl: "", allowFailure: false }];
    const outcome = await actions.retryJobsAndWait({ projectId: 42, pipeline, jobs, timeoutMs: 60_000, pollMs: 1000 });
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" && outcome.failedJobs.map((j) => j.name)).toEqual(["Tests › unit"]);
    expect(count("POST", "/repos/acme/app/actions/runs/11/rerun-failed-jobs")).toBe(1);
  });

  it("relance refusée : rend l'état actuel du commit sans attendre de nouvelle tentative", async () => {
    const { actions, count } = setup([
      runRoute(11, [run(11, { conclusion: "failure" })]),
      {
        method: "POST",
        path: "/repos/acme/app/actions/runs/11/rerun-failed-jobs",
        respond: { status: 403, text: "Must have admin rights" },
      },
      runsRoute([[run(10), run(11, { conclusion: "failure" })]]),
      jobsRoute(11, [{ id: 111, name: "unit", conclusion: "failure" }]),
    ]);
    const jobs = [{ id: 111, runId: 11 }] as unknown as Job[];
    const outcome = await actions.retryJobsAndWait({ projectId: 42, pipeline, jobs, timeoutMs: 60_000, pollMs: 1000 });
    expect(outcome.kind).toBe("failed");
    expect(count("POST", "/repos/acme/app/actions/runs/11/rerun-failed-jobs")).toBe(1);
  });

  it("nouvelle tentative jamais terminée : timeout avec l'état du commit", async () => {
    const { actions } = setup([
      runRoute(11, [run(11, { conclusion: "failure" }), run(11, { run_attempt: 2, status: "in_progress", conclusion: null })]),
      { method: "POST", path: "/repos/acme/app/actions/runs/11/rerun-failed-jobs", respond: { status: 201 } },
      runsRoute([[run(10), run(11, { run_attempt: 2, status: "in_progress", conclusion: null })]]),
    ]);
    const jobs = [{ id: 111, runId: 11 }] as unknown as Job[];
    expect(await actions.retryJobsAndWait({ projectId: 42, pipeline, jobs, timeoutMs: 3000, pollMs: 1000 })).toEqual({
      kind: "timeout",
      pipeline: { id: 10, status: "running", sha: SHA, ref: "saver/1-feature", webUrl: CHECKS },
    });
  });
});

describe("GitHubActions : branche par défaut", () => {
  const base = (id: number, sha: string, extra: Partial<RawRun> = {}) => run(id, { head_sha: sha, head_branch: "main", ...extra });

  it("latestFinishedPipeline : dernier commit de la branche dont la CI est terminée, runs de PR et d'autres branches exclus", async () => {
    const { actions, calls } = setup([
      {
        path: "/repos/acme/app/actions/runs",
        respond: {
          json: {
            workflow_runs: [
              base(50, "s4", { event: "pull_request", conclusion: "failure" }),
              base(49, "s4", { head_branch: "feature" }),
              base(48, "s3", { status: "in_progress", conclusion: null }),
              base(47, "s2", { workflow_id: 1, status: "completed", conclusion: "skipped" }),
              base(46, "s1", { workflow_id: 1 }),
              base(45, "s1", { workflow_id: 2, conclusion: "failure" }),
              base(40, "s0"),
            ],
          },
        },
      },
    ]);
    expect(await actions.latestFinishedPipeline(42, "main")).toEqual({
      id: 45,
      status: "failed",
      sha: "s1",
      ref: "main",
      webUrl: "https://github.com/acme/app/commit/s1/checks",
    });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({ branch: "main", per_page: "50" });
  });

  it("latestFinishedPipeline : null si aucun commit n'a de CI terminée", async () => {
    const { actions } = setup([
      {
        path: "/repos/acme/app/actions/runs",
        respond: { json: { workflow_runs: [base(48, "s3", { status: "queued", conclusion: null })] } },
      },
    ]);
    expect(await actions.latestFinishedPipeline(42, "main")).toBeNull();
  });

  it("pipelineFailedJobs : jobs en échec des runs du commit, sans les runs de PR quand le pipeline vient d'un push", async () => {
    const { actions } = setup([
      { path: "/repos/acme/app/actions/runs/45", respond: { json: base(45, "s1", { conclusion: "failure" }) } },
      runsRoute([[base(45, "s1", { conclusion: "failure" }), base(46, "s1", { event: "pull_request", conclusion: "failure" })]]),
      jobsRoute(45, [{ id: 451, name: "build", conclusion: "failure" }]),
      jobsRoute(46, [{ id: 461, name: "pr-check", conclusion: "failure" }]),
    ]);
    expect((await actions.pipelineFailedJobs(42, 45)).map((j) => j.name)).toEqual(["Tests › build"]);
  });

  it("pipelineFailedJobs : pipeline d'une PR, ses runs de PR sont gardés", async () => {
    const { actions } = setup([
      { path: "/repos/acme/app/actions/runs/46", respond: { json: base(46, "s1", { event: "pull_request", conclusion: "failure" }) } },
      runsRoute([[base(45, "s1", { conclusion: "failure" }), base(46, "s1", { event: "pull_request", conclusion: "failure" })]]),
      jobsRoute(45, [{ id: 451, name: "build", conclusion: "failure" }]),
      jobsRoute(46, [{ id: 461, name: "pr-check", conclusion: "failure" }]),
    ]);
    expect((await actions.pipelineFailedJobs(42, 46)).map((j) => j.id)).toEqual([451, 461]);
  });
});

describe("GitHubActions.jobLog", () => {
  it("log du job nettoyé (horodatages, groupes) et tronqué au début", async () => {
    const raw = [
      "2026-12-01T10:00:00.0000000Z ##[group]Run npm test",
      "2026-12-01T10:00:01.0000000Z ok",
      "2026-12-01T10:00:02.0000000Z ##[error]boom",
    ].join("\n");
    const { actions } = setup([{ path: "/repos/acme/app/actions/jobs/5/logs", respond: { text: raw } }]);
    expect(await actions.jobLog(42, 5)).toBe("Run npm test\nok\nerror: boom");
    const short = await actions.jobLog(42, 5, 11);
    expect(short).toMatch(/caractères tronqués au début/);
    expect(short.endsWith("error: boom")).toBe(true);
  });
});
