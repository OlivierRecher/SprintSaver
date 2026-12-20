import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { SIGNATURE } from "../../src/domain/comments.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRunError, ProjectCommandError, type Extensions, type TicketEvent, type TicketState } from "../../src/contracts.js";
import type { Config, ProjectConfig } from "../../src/config/schema.js";
import type { EffortLevelOverride, TicketEffort } from "../../src/config/effort.js";
import { paths } from "../../src/config/paths.js";
import { createTicketProcessor, InvalidRunOption, mrTitle } from "../../src/engine/processor.js";
import {
  CallLog,
  FakeAgent,
  FakeGit,
  FakeGitLab,
  MemoryCommandStore,
  MemoryRecorder,
  MemoryStore,
  basePipeline,
  ciFailed,
  ciNoRunner,
  ciSuccess,
  job,
  makeConfig,
  makeProject,
  red,
} from "../helpers/fakes.js";

const KEY = "demo-12";
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sprintsaver-engine-"));
  process.env.SPRINTSAVER_HOME = home;
});
afterEach(() => {
  delete process.env.SPRINTSAVER_HOME;
  rmSync(home, { recursive: true, force: true });
});

interface Harness {
  log: CallLog;
  gitlab: FakeGitLab;
  git: FakeGit;
  agent: FakeAgent;
  store: MemoryStore;
  recorder: MemoryRecorder;
  config: Config;
  project: ProjectConfig;
  clock: { now: Date };
  run: (opts?: { manual?: boolean; acceptCi?: boolean; effort?: TicketEffort }) => Promise<TicketState>;
}

function harness(
  opts: { config?: Partial<Config>; project?: Partial<ProjectConfig>; commandStore?: MemoryCommandStore; extensions?: Extensions } = {},
): Harness {
  const log = new CallLog();
  const gitlab = new FakeGitLab(log);
  const git = new FakeGit(log);
  const agent = new FakeAgent(log, gitlab);
  const store = new MemoryStore();
  const recorder = new MemoryRecorder();
  const project = makeProject(opts.project);
  const config = makeConfig(opts.config, project);
  const clock = { now: new Date("2026-11-23T10:00:00Z") };
  const userHome = join(home, "user");
  const processor = createTicketProcessor({
    config,
    gitlab,
    git,
    agent,
    store,
    recorder,
    now: () => clock.now,
    userHome,
    commandStore: opts.commandStore,
    extensions: opts.extensions,
  });
  return {
    log,
    gitlab,
    git,
    agent,
    store,
    recorder,
    config,
    project,
    clock,
    run: (o) => processor.process(project, 12, o),
  };
}

/** Plafonds du niveau medium (celui des tickets par défaut) surchargés. */
function mediumLimits(limits: EffortLevelOverride["limits"]): Config["effort"] {
  return { default: "medium", levels: { medium: { limits } } };
}

function before(h: Harness, a: string, b: string): void {
  const ia = h.log.indexOf(a);
  const ib = h.log.indexOf(b);
  expect(ia, `${a} absent`).toBeGreaterThanOrEqual(0);
  expect(ib, `${b} absent`).toBeGreaterThanOrEqual(0);
  expect(ia, `${a} doit précéder ${b}`).toBeLessThan(ib);
}

/** Exécute un parcours nominal jusqu'à `phase` puis fabrique l'état tel qu'un crash l'aurait laissé. */
async function stateAt(phase: TicketState["phase"]): Promise<TicketState> {
  const h = harness({ config: { retro: { enabled: false } } });
  await h.run();
  const final = (await h.store.load(KEY))!;
  return {
    ...final,
    phase,
    mrIid: undefined,
    mrUrl: undefined,
    reviewedSha: undefined,
    proofs: [],
    nits: [],
    counters: { testFix: 0, review: 0, ci: 0 },
    deliverySteps: undefined,
  };
}

describe("glab connecté avec un jeton de projet (ADR, amendements 1 et 2)", () => {
  const human = { kind: "gitlab" as const, url: "https://gitlab.com", username: "olivier", userId: 5 };
  const withBot = (h: Harness) => {
    let calls = 0;
    // Le jeton est celui du bot : GitLab le verrait comme utilisateur courant. Le moteur ne doit jamais s'en servir.
    h.gitlab.currentUser = async () => {
      calls++;
      return { id: 900, username: "project_7_bot", name: "bot" };
    };
    return () => calls;
  };

  it("la MR est assignée à l'humain de la config, jamais au bot du jeton", async () => {
    const h = harness({ config: { forge: human } });
    const currentUserCalls = withBot(h);
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.gitlab.mrUpdates.at(-1)!.patch.assignees).toEqual([{ id: 5, username: "olivier" }]);
    expect(currentUserCalls()).toBe(0);
  });

  it("les mentions des commentaires visent l'humain, pas le bot", async () => {
    const h = harness({ config: { forge: human } });
    withBot(h);
    h.agent.on("analyse", () => ({
      type: "feature",
      summary: "s",
      plan: [],
      criteria: [],
      precedents: [],
      assumptions: [],
      blockingQuestions: ["Quel arrondi ?"],
    }));
    await h.run();
    const comment = h.gitlab.comments.at(-1)!;
    expect(comment).toContain("@olivier");
    expect(comment).not.toContain("project_7_bot");
  });
});

describe("parcours nominal", () => {
  it("mène le ticket jusqu'à la MR Ready, dans le bon ordre", async () => {
    const h = harness();
    const state = await h.run();

    expect(state.phase).toBe("finalized");
    expect(state.branch).toBe("sprintsaver/12-afficher-le-total-du-panier");
    expect(state.worktreePath).toBe(paths.worktree(KEY));

    // Prise en charge : label retiré puis statut en cours, avant toute session agent.
    before(h, "gitlab.removeLabel:auto::ready", "gitlab.setStatus:inProgress");
    before(h, "gitlab.setStatus:inProgress", "git.createOrReuseWorktree");
    before(h, "git.prepareWorktree", "agent.analyse");

    // Sessions dans l'ordre de l'ADR.
    expect(h.agent.phases()).toEqual(["analyse", "write-tests", "implement", "review", "verify-criteria", "mr-writeup", "retro"]);

    // Commits conventionnels.
    expect(h.git.commits).toEqual(["test: tests des critères du ticket #12", "feat: Afficher le total du panier (#12)"]);
    before(h, "git.commit:feat", "git.run:npm test");
    before(h, "git.run:npm test", "agent.review");

    // MR draft, puis CI, puis ready et assignée.
    before(h, "agent.verify-criteria", "git.push");
    before(h, "git.push", "gitlab.createDraftMr");
    expect(h.log.indexOf("gitlab.createDraftMr:Afficher le total du panier (#12)")).toBeGreaterThanOrEqual(0);
    before(h, "gitlab.createDraftMr", "gitlab.waitForPipeline");
    before(h, "gitlab.waitForPipeline", "git.rebaseOnDefault");
    before(h, "agent.mr-writeup", "gitlab.updateMr:assignee=42");
    before(h, "gitlab.updateMr:assignee=42", "gitlab.markMrReady");
    const final = h.gitlab.mrUpdates.at(-1)!;
    expect(final.patch.title).toBe("Total du panier (#12)");
    expect(final.patch.assignees).toEqual([{ id: 42, username: "me" }]);

    // Cases prouvées cochées (0 et 1), la non testable reste décochée.
    before(h, "gitlab.markMrReady", "gitlab.updateIssueDescription");
    expect(h.gitlab.issue.description).toContain("- [x] le bouton affiche le total");
    expect(h.gitlab.issue.description).toContain("- [x] le total est arrondi au centime");
    expect(h.gitlab.issue.description).toContain("- [ ] le design est joli");

    // Statut livré, commentaire, worktree supprimé, en dernier.
    before(h, "gitlab.updateIssueDescription", "gitlab.setStatus:inReview");
    before(h, "gitlab.setStatus:inReview", "git.removeWorktree");
    expect(existsSync(state.worktreePath)).toBe(false);
    expect(h.gitlab.comments).toHaveLength(2); // prise en charge + livraison
    expect(h.gitlab.comments[1]).toContain(state.mrUrl!);

    // État cohérent et sauvegardé à chaque phase.
    expect(state.analysis?.criteria.map((c) => c.testable)).toEqual([true, true, false]);
    expect(state.proofs.filter((p) => p.proven).map((p) => p.index)).toEqual([0, 1]);
    expect(state.tests).toHaveLength(2);
    expect(state.nits).toHaveLength(1);
    expect(state.pickupCommented).toBe(true);
    for (const phase of [
      "picked",
      "prepared",
      "analysed",
      "tests_written",
      "implemented",
      "tests_green",
      "reviewed",
      "pushed",
      "ci_green",
      "finalized",
    ]) {
      expect(h.store.savedPhases).toContain(phase);
    }

    // Résumés de phase et rétro.
    expect(h.recorder.summaries.map((s) => s.phase)).toEqual(
      expect.arrayContaining(["analyse", "tests-local", "review", "ci", "mr-writeup", "retro"]),
    );
    const retroReq = h.agent.requests.find((r) => r.phase === "retro")!;
    // Copie des skills de l'utilisateur dans le dossier du run : la session ne peut pas écrire dans ~/.sprintsaver.
    expect(retroReq.worktreePath).toBe(join(paths.run(KEY), "retro-skills"));
    expect(retroReq.prompt).toContain("Projet : demo");
    expect(readFileSync(join(paths.run(KEY), "retro.md"), "utf8")).toContain("lancer les tests plus tôt");
    expect(readFileSync(join(paths.run(KEY), "retro.patch"), "utf8")).toContain("skills/projects/demo.md");
  });

  it("donne aux sessions le ticket, les images et la branche par défaut, mais pas le résumé de l'implémenteur à la review", async () => {
    const h = harness();
    h.agent.on("implement", () => ({ summary: "RESUME-IMPLEMENTEUR", testsAdjusted: [], testsPassingLocally: true }));
    await h.run();
    const analyse = h.agent.requests.find((r) => r.phase === "analyse")!;
    expect(analyse.context).toContain("Afficher le total du panier");
    expect(analyse.context).toContain("@bob");
    expect(analyse.context).toContain(join(".sprintsaver", "images", "shot.png"));
    expect(analyse.context).toContain("origin/main");
    const review = h.agent.requests.find((r) => r.phase === "review")!;
    expect(`${review.prompt}${review.context}`).not.toContain("RESUME-IMPLEMENTEUR");
    expect(review.prompt).toContain("diff --git");
  });

  it("utilise fix: et le type bug quand les labels le disent", async () => {
    const h = harness();
    h.gitlab.issue = { ...h.gitlab.issue, labels: ["bug"] };
    const state = await h.run();
    expect(state.analysis?.type).toBe("bug");
    expect(state.analysis?.typeSource).toBe("labels");
    expect(h.git.commits[1]).toBe("fix: Afficher le total du panier (#12)");
    expect(h.agent.requests.find((r) => r.phase === "analyse")!.ticketType).toBe("bug");
  });

  it("ticket déjà livré : commente, retire le label et ne fait rien d'autre", async () => {
    const h = harness();
    await h.run();
    h.log.entries.length = 0;
    h.gitlab.comments.length = 0;
    const again = await h.run();
    expect(again.phase).toBe("finalized");
    expect(h.gitlab.comments).toHaveLength(1);
    expect(h.gitlab.comments[0]).toContain("déjà été livré");
    expect(h.log.entries.filter((e) => !e.startsWith("gitlab.comment") && !e.startsWith("gitlab.removeLabel"))).toEqual([]);
  });
});

describe("blocages à l'analyse", () => {
  it("questions bloquantes : needs-info, mention de l'auteur et de l'utilisateur", async () => {
    const h = harness();
    h.agent.on("analyse", () => ({
      type: "feature",
      summary: "s",
      plan: [],
      criteria: [],
      precedents: [],
      assumptions: [],
      blockingQuestions: ["Quel arrondi ?"],
    }));
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.phaseBeforeBlock).toBe("prepared");
    expect(state.blockedReason).toMatch(/ambiguïtés/);
    expect(h.agent.phases()).toEqual(["analyse", "retro"]);
    const comment = h.gitlab.comments.at(-1)!;
    expect(comment).toContain("@alice");
    expect(comment).toContain("@me");
    expect(comment).toContain("Quel arrondi ?");
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(1);
    expect(h.git.pushes).toHaveLength(0); // aucun commit : rien à pousser
    expect(existsSync(state.worktreePath)).toBe(true);
  });

  it("aucune case à cocher : pas de blocage, l'analyse part du texte du ticket", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.issue = { ...h.gitlab.issue, description: "Juste du texte.\n\n```\n- [ ] dans un bloc de code\n```" };
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.analysis?.criteria).toEqual([]);
    expect(h.agent.requests[0]!.prompt).toContain("aucune case à cocher");
    expect(h.agent.phases()).not.toContain("write-tests");
    expect(h.gitlab.comments.join("\n")).not.toContain("Précisions nécessaires");
  });

  it("cases dans les commentaires : critères en plus, seule la description est cochée", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.issue = { ...h.gitlab.issue, description: "Contexte.\n\n- [ ] le bouton affiche le total" };
    h.gitlab.notes = [
      {
        id: 5,
        authorUsername: "bob",
        body: "Aussi :\n- [ ] le total est arrondi\n- [ ] le bouton affiche le total",
        createdAt: "2026-11-02T10:00:00Z",
      },
      { id: 6, authorUsername: "me", body: `- [ ] case de SprintSaver\n\n${SIGNATURE}`, createdAt: "2026-11-02T11:00:00Z" },
    ];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.analysis?.criteria.map((c) => [c.index, c.text, c.noteId])).toEqual([
      [0, "le bouton affiche le total", undefined],
      [1, "le total est arrondi", 5],
    ]);
    expect(h.agent.requests[0]!.context).toContain("[1] le total est arrondi (commentaire de @bob)");
    expect(h.gitlab.descriptions.at(-1)).toBe("Contexte.\n\n- [x] le bouton affiche le total");
  });
});

describe("boucles", () => {
  it("plafond test/fix : bloqué, WIP poussé, worktree conservé", async () => {
    const h = harness({ config: { effort: mediumLimits({ testFix: 2 }) } });
    h.git.testResults = [red(), red(), red(), red()];
    h.agent.on("test-fix", () => {
      h.git.dirty = true; // la dernière correction laisse des fichiers modifiés
      return { summary: "x", rootCause: "y", testsAdjusted: [], unrelatedToTicket: false };
    });
    h.git.commitAll = (() => {
      const orig = FakeGit.prototype.commitAll.bind(h.git);
      return async (wt: string, msg: string) => (msg.startsWith("fix: corrige") ? null : orig(wt, msg));
    })();
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.phaseBeforeBlock).toBe("implemented");
    expect(state.counters.testFix).toBe(3);
    expect(state.blockedReason).toMatch(/test\/fix/);
    expect(h.agent.phases().filter((p) => p === "test-fix")).toHaveLength(2);
    expect(h.git.commits.at(-1)).toBe("wip: travail en cours SprintSaver");
    expect(h.git.pushes).toHaveLength(1);
    expect(h.log.count("git.removeWorktree")).toBe(0);
    expect(existsSync(state.worktreePath)).toBe(true);
    expect(h.gitlab.comments.at(-1)).toContain("total arrondi"); // test en échec repéré dans la sortie
    const local = h.recorder.summaries.filter((s) => s.phase === "tests-local");
    expect(local.map((s) => s.outcome)).toEqual(["retry", "retry", "blocked"]);
  });

  it("review avec un bloquant puis OK", async () => {
    const h = harness();
    h.agent.on("review", [
      {
        findings: [{ severity: "blocking", category: "bug", file: "src/cart.ts", line: 3, description: "division par zéro" }],
        summary: "",
      },
      { findings: [], summary: "ok" },
    ]);
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.counters.review).toBe(1);
    expect(h.agent.phases()).toEqual([
      "analyse",
      "write-tests",
      "implement",
      "review",
      "verify-criteria",
      "review-fix",
      "review",
      "verify-criteria",
      "mr-writeup",
      "retro",
    ]);
    expect(h.agent.requests.find((r) => r.phase === "review-fix")!.prompt).toContain("division par zéro");
    expect(h.git.commits).toContain("fix(review): corrige les retours de review (#12)");
    before(h, "git.commit:fix(review)", "agent.mr-writeup");
    expect(h.log.count("git.run:npm test")).toBe(2); // tests relancés après le correctif
  });

  it("critère non prouvé : devient un finding bloquant puis review-fix", async () => {
    const h = harness();
    h.agent.on("verify-criteria", [
      {
        proofs: [
          { index: 0, proven: true, tests: ["t"], reason: "ok" },
          { index: 1, proven: false, tests: [], reason: "n'asserte pas l'arrondi" },
        ],
      },
      {
        proofs: [
          { index: 0, proven: true, tests: ["t"], reason: "ok" },
          { index: 1, proven: true, tests: ["t2"], reason: "ok" },
        ],
      },
    ]);
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    const fix = h.agent.requests.find((r) => r.phase === "review-fix")!;
    expect(fix.prompt).toContain("[criterion]");
    expect(fix.prompt).toContain("n'asserte pas l'arrondi");
    expect(state.proofs.every((p) => p.proven)).toBe(true);
  });

  it("plafond de review : bloqué", async () => {
    const h = harness({ config: { retro: { enabled: false }, effort: mediumLimits({ review: 1 }) } });
    h.agent.on("review", () => ({ findings: [{ severity: "blocking", category: "security", description: "injection SQL" }], summary: "" }));
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/review/);
    expect(h.gitlab.comments.at(-1)).toContain("injection SQL");
  });
});

describe("CI", () => {
  it("job instable : relance réussie → flakyJobs, livraison", async () => {
    const h = harness();
    h.gitlab.pipelineOutcomes = [ciFailed([job("e2e")])];
    h.gitlab.retryOutcomes = [ciSuccess()];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.flakyJobs).toEqual(["e2e"]);
    expect(h.agent.phases()).not.toContain("ci-fix");
    // Base verte consultée avant la relance, une seule fois.
    expect(h.log.count("gitlab.latestFinishedPipeline")).toBe(1);
    before(h, "gitlab.latestFinishedPipeline", "gitlab.retryJobsAndWait");
  });

  it("CI de la base cassée sur d'autres jobs : relance, puis blocage spécial, sans ci-fix", async () => {
    const h = harness();
    h.gitlab.pipelineOutcomes = [ciFailed()];
    h.gitlab.retryOutcomes = [ciFailed()];
    h.gitlab.base = basePipeline("failed");
    h.gitlab.baseFailedJobs = [job("deploy", 900)];
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.phaseBeforeBlock).toBe("pushed");
    expect(state.blockedReason).toMatch(/CI de main cassée/);
    expect(h.log.count("gitlab.retryJobsAndWait")).toBe(1);
    expect(h.agent.phases()).not.toContain("ci-fix");
    const comment = h.gitlab.comments.at(-1)!;
    expect(comment).toContain("https://gitlab.example.com/p/99");
    expect(comment).not.toContain("n'ont pas été relancés");
    expect(comment).toContain("Log du job unit (extrait)");
    expect(comment).toContain("Error: expected 2 got 3");
    expect(h.gitlab.mrUpdates.length).toBeGreaterThan(0); // description de MR mise à jour
  });

  it("jobs en échec aussi sur la base : blocage immédiat, sans relance, avec l'extrait des logs", async () => {
    const h = harness();
    h.gitlab.pipelineOutcomes = [ciFailed([job("db", 41), job("app", 42)])];
    h.gitlab.base = basePipeline("failed");
    h.gitlab.baseFailedJobs = [job("db", 900), job("edge-functions", 901)];
    h.gitlab.jobLogs.set(41, '$ psql -f schema.sql\nERROR: relation "events" does not exist\nJob failed: exit code 1');
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/CI de main cassée/);
    expect(h.log.count("gitlab.retryJobsAndWait")).toBe(0);
    expect(h.log.count("gitlab.pipelineFailedJobs:99")).toBe(1);
    expect(state.ciRetriedShas ?? []).toEqual([]);
    expect(h.agent.phases()).not.toContain("ci-fix");
    const comment = h.gitlab.comments.at(-1)!;
    expect(comment).toContain("En échec ici comme sur `main` : `db` (non relancés).");
    expect(comment).toContain("`/saver skip ci`");
    expect(comment).toContain('ERROR: relation "events" does not exist');
    expect(comment).toContain("https://gitlab.example.com/j/42"); // les autres jobs en échec du ticket aussi
  });

  it("jobs de la base illisibles : relance comme avant", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed([job("e2e")])];
    h.gitlab.retryOutcomes = [ciSuccess()];
    h.gitlab.base = basePipeline("failed");
    h.gitlab.pipelineFailedJobs = async () => {
      throw new Error("HTTP 500");
    };
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.flakyJobs).toEqual(["e2e"]);
  });

  it("résumé de phase CI : extrait du log de chaque job en échec, log lu une seule fois par job", async () => {
    const h = harness();
    h.gitlab.pipelineOutcomes = [ciFailed([job("unit", 31)]), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed([job("unit", 32)])];
    h.gitlab.jobLogs.set(32, "npm warn deprecated foo@1\n$ npm test\nFAIL src/cart.test.ts\nTests: 1 failed, 9 passed");
    await h.run();
    const ci = h.recorder.summaries.filter((s) => s.phase === "ci");
    const retryFacts = ci[1]!.facts.join("\n");
    expect(retryFacts).toContain("log de unit : ");
    expect(retryFacts).toContain("FAIL src/cart.test.ts | Tests: 1 failed, 9 passed");
    expect(retryFacts).not.toContain("npm warn deprecated");
    expect(ci[0]!.facts.join("\n")).toContain("Error: expected 2 got 3");
    // Résumé puis ci-fix : le log du job 32 n'est lu qu'une fois.
    expect(h.gitlab.jobLogCalls).toEqual([
      { projectId: 7, jobId: 31 },
      { projectId: 7, jobId: 32 },
    ]);
    expect(h.agent.requests.find((r) => r.phase === "ci-fix")!.prompt).toContain("FAIL src/cart.test.ts");
  });

  it("plafond d'itérations CI : commentaire de blocage avec l'extrait des logs", async () => {
    const h = harness({ config: { retro: { enabled: false }, effort: mediumLimits({ ci: 1 }) } });
    h.gitlab.pipelineOutcomes = [ciFailed([job("unit", 31)]), ciFailed([job("unit", 33)])];
    h.gitlab.retryOutcomes = [ciFailed([job("unit", 32)]), ciFailed([job("unit", 34)])];
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/plafond d'itérations CI/);
    expect(h.agent.phases().filter((p) => p === "ci-fix")).toHaveLength(1);
    const comment = h.gitlab.comments.at(-1)!;
    expect(comment).toContain("Log du job unit (extrait)");
    expect(comment).toContain("log du job 34");
  });

  it("ci-fix puis vert : commit, tests, re-review du delta, push", async () => {
    const h = harness();
    h.gitlab.pipelineOutcomes = [ciFailed([job("unit", 31)]), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed([job("unit", 32)])];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.counters.ci).toBe(1);
    const ciFix = h.agent.requests.find((r) => r.phase === "ci-fix")!;
    expect(ciFix.prompt).toContain("log du job 32");
    expect(h.git.commits).toContain("fix(ci): corrige la CI (#12)");
    before(h, "git.commit:fix(ci)", "git.diffRange");
    expect(h.git.diffRanges).toEqual([["sha2", "sha3"]]);
    // review complète + review du delta, une seule vérification des critères
    expect(h.agent.phases().filter((p) => p === "review")).toHaveLength(2);
    expect(h.agent.phases().filter((p) => p === "verify-criteria")).toHaveLength(1);
    expect(h.git.pushes.map((p) => p.head)).toEqual(["sha2", "sha3"]);
    expect(h.gitlab.waitCalls.map((c) => c.sha)).toEqual(["sha2", "sha3"]);
    expect(state.reviewedSha).toBe("sha3");
  });
});

describe("reprise", () => {
  it("après un crash à implemented : reprend aux tests sans refaire l'analyse", async () => {
    const saved = await stateAt("implemented");
    const h = harness();
    await h.store.save(saved);
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.agent.phases()).toEqual(["review", "verify-criteria", "mr-writeup", "retro"]);
    // rien d'autre avant les tests (hors mise à jour du commentaire de statut)
    expect(h.log.entries.filter((e) => e !== "gitlab.updateNote")[0]).toBe("git.run:npm test");
    expect(h.log.count("gitlab.removeLabel")).toBe(0);
    expect(h.log.count("gitlab.setStatus:inProgress")).toBe(0);
    before(h, "git.run:npm test", "agent.review");
    expect(h.gitlab.comments).toHaveLength(1); // seulement la livraison
  });

  it("ticket bloqué remis en file : compteurs remis à zéro, analyse refaite, même branche", async () => {
    const saved = await stateAt("blocked");
    const h = harness();
    await h.store.save({
      ...saved,
      phaseBeforeBlock: "tests_green",
      blockedReason: "plafond",
      counters: { testFix: 5, review: 2, ci: 0 },
      branch: "sprintsaver/12-ancien-titre",
      startedAt: "2026-11-20T08:00:00Z",
    });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.resumeCount).toBe(1);
    expect(state.branch).toBe("sprintsaver/12-ancien-titre");
    expect(state.counters).toEqual({ testFix: 0, review: 0, ci: 0 });
    expect(state.startedAt).toBe("2026-11-23T10:00:00.000Z");
    expect(state.blockedReason).toBeUndefined();
    before(h, "gitlab.removeLabel", "gitlab.setStatus:inProgress");
    expect(h.agent.phases()[0]).toBe("analyse");
    expect(h.log.indexOf("git.createOrReuseWorktree:sprintsaver/12-ancien-titre")).toBeGreaterThanOrEqual(0);
  });

  it("durée maximale dépassée (temps actif cumulé) : bloqué avant la phase suivante", async () => {
    const saved = await stateAt("implemented");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, activeMs: 4 * 3_600_000 }); // 4 h actives > 180 min
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/durée maximale/);
    expect(h.agent.phases()).toEqual([]);
    expect(h.log.count("git.run")).toBe(0);
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(1);
  });

  it("arrêt demandé : s'arrête après la phase en cours sans bloquer", async () => {
    const h = harness();
    const ctrl = new AbortController();
    h.agent.on("write-tests", () => {
      ctrl.abort();
      return { tests: [], redEvidence: "", notes: "" };
    });
    const processor = createTicketProcessor({ ...h, now: () => h.clock.now });
    const state = await processor.process(h.project, 12, { signal: ctrl.signal });
    expect(state.phase).toBe("tests_written");
    expect(h.agent.phases()).toEqual(["analyse", "write-tests"]);
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(0);
  });
});

describe("erreurs", () => {
  it("AgentRunError : blocage avec la raison", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("implement", () => {
      throw new AgentRunError("trop de tours", "implement", "max_turns");
    });
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/implement.*nombre maximal de tours/);
    expect(h.recorder.summaries.find((s) => s.phase === "implement")?.outcome).toBe("error");
  });

  it("erreur technique : blocage, et les échecs du blocage ne masquent pas la cause", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.git.prepareWorktree = async () => {
      throw new Error("setup KO");
    };
    h.gitlab.setStatus = async (_p, _i, role) => {
      if (role === "blocked") throw new Error("GraphQL down");
    };
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toBe("erreur technique : setup KO");
    expect(h.gitlab.comments.at(-1)).toContain("setup KO");
  });
});

describe("setup du projet en échec", () => {
  it("commentaire court : cause, commande, extrait utile de la sortie sans le bruit npm", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const output = [
      ...Array.from({ length: 30 }, (_, i) => `npm warn deprecated pkg${i}@1.0.0: obsolète`),
      "added 1082 packages in 54s",
      "ERROR: No matching distribution found for ortools==9.15",
    ].join("\n");
    h.git.prepareWorktree = async () => {
      throw new ProjectCommandError("setup du projet", "npm ci && pip install -r req.txt", "code 1", output);
    };
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    const comment = h.gitlab.comments.at(-1)!;
    expect(comment).toContain("**Bloqué** : setup du projet en échec (code 1)\n\n- Commande : `npm ci && pip install -r req.txt`");
    expect(comment).toContain("ERROR: No matching distribution found for ortools==9.15\n```");
    expect(comment).not.toContain("npm warn deprecated");
    expect(comment).not.toContain("--accept-ci");
    // Le terminal (`run`, `status`) et la rétro voient aussi l'extrait.
    expect(state.blockedReason).toMatch(/^setup du projet en échec \(code 1\)\n[\s\S]*ortools/);
    expect(state.blockedByCi).toBeUndefined();
  });
});

describe("run --accept-ci", () => {
  async function blockedOnBaseCi(h: Harness): Promise<TicketState> {
    h.gitlab.pipelineOutcomes = [ciFailed([job("db", 41)])];
    h.gitlab.base = basePipeline("failed");
    h.gitlab.baseFailedJobs = [job("db", 900)];
    const blocked = await h.run();
    expect(blocked.phase).toBe("blocked");
    expect(blocked.blockedByCi).toBe(true);
    return blocked;
  }

  it("livre un ticket bloqué par la CI sans refaire l'analyse ni attendre de pipeline, et la MR le signale", async () => {
    const h = harness();
    await blockedOnBaseCi(h);
    const phasesBefore = h.agent.phases().length;
    const waitsBefore = h.log.count("gitlab.waitForPipeline");
    const state = await h.run({ manual: true, acceptCi: true });
    expect(state.phase).toBe("finalized");
    expect(state.ciAccepted).toBe(true);
    expect(state.blockedByCi).toBeUndefined();
    expect(h.agent.phases().slice(phasesBefore)).toEqual(["mr-writeup", "retro"]);
    expect(h.log.count("gitlab.waitForPipeline")).toBe(waitsBefore);
    const description = h.gitlab.mrUpdates
      .map((u) => u.patch.description)
      .filter(Boolean)
      .at(-1)!;
    expect(description).toContain("**CI rouge acceptée manuellement**");
    expect(h.gitlab.comments.at(-1)).toContain("**MR prête à relire**");
  });

  it("recrée le worktree supprimé depuis le blocage", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const blocked = await blockedOnBaseCi(h);
    rmSync(blocked.worktreePath, { recursive: true, force: true });
    const prepares = h.log.count("git.prepareWorktree");
    const state = await h.run({ manual: true, acceptCi: true });
    expect(state.phase).toBe("finalized");
    expect(h.log.count("git.prepareWorktree")).toBe(prepares + 1);
  });

  it("refusé pour un ticket jamais traité ou bloqué hors CI", async () => {
    const fresh = harness();
    await expect(fresh.run({ manual: true, acceptCi: true })).rejects.toThrow(InvalidRunOption);
    expect(fresh.log.count("gitlab.removeLabel")).toBe(0);

    const h = harness({ config: { retro: { enabled: false } } });
    h.git.prepareWorktree = async () => {
      throw new Error("setup KO");
    };
    expect((await h.run()).phase).toBe("blocked");
    await expect(h.run({ manual: true, acceptCi: true })).rejects.toThrow(
      /--accept-ci ne s'applique qu'à un ticket arrêté ou bloqué pendant la CI/,
    );
  });

  it("une reprise normale d'un ticket bloqué par la CI repart de l'analyse, sans acceptation", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedOnBaseCi(h);
    h.gitlab.base = basePipeline("success");
    const state = await h.run({ manual: true });
    expect(state.phase).toBe("finalized");
    expect(state.ciAccepted).toBeUndefined();
    expect(h.agent.phases().filter((p) => p === "analyse")).toHaveLength(2);
  });
});

describe("finalisation", () => {
  it("rebase avec conflit résolu : tests, review, push forcé, CI, puis livraison", async () => {
    const h = harness();
    h.git.rebaseStops = [{ files: ["src/cart.ts"] }];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    before(h, "git.rebaseOnDefault", "agent.rebase-fix");
    before(h, "agent.rebase-fix", "git.rebaseContinue");
    const tail = h.log.entries.slice(h.log.indexOf("git.rebaseContinue"));
    const afterRebase = { indexOf: (p: string) => tail.findIndex((e) => e.startsWith(p)) };
    expect(afterRebase.indexOf("git.run:npm test")).toBeGreaterThan(0);
    expect(afterRebase.indexOf("agent.review")).toBeGreaterThan(afterRebase.indexOf("git.run:npm test"));
    expect(afterRebase.indexOf("git.push:force")).toBeGreaterThan(afterRebase.indexOf("agent.review"));
    expect(afterRebase.indexOf("gitlab.waitForPipeline")).toBeGreaterThan(afterRebase.indexOf("git.push:force"));
    expect(afterRebase.indexOf("gitlab.markMrReady")).toBeGreaterThan(afterRebase.indexOf("gitlab.waitForPipeline"));
    const rebaseReview = h.agent.requests.filter((r) => r.phase === "review").at(-1)!;
    expect(rebaseReview.prompt).toContain("src/cart.ts");
    expect(h.gitlab.waitCalls).toHaveLength(2);
  });

  it("conflit non résolu après 2 tentatives sur le même commit (marqueurs restants) : rebase annulé, bloqué", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.git.rebaseStops = [{ files: ["a.ts"], failedAttempts: 99 }];
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(h.agent.phases().filter((p) => p === "rebase-fix")).toHaveLength(2);
    expect(h.log.count("git.rebaseAbort")).toBe(1);
    expect(state.blockedReason).toMatch(/conflits de rebase.*2 tentatives sur le même commit/);
  });

  it("tentatives comptées par arrêt du rebase : 4 commits en conflit résolus, au-delà de 3 tentatives au total", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    // c1 résolu du 1er coup ; c2 en 2 tentatives ; c3 et c4 du 1er coup.
    h.git.rebaseStops = [
      { id: "c1", files: ["a.ts"] },
      { id: "c2", files: ["b.ts"], failedAttempts: 1 },
      { id: "c3", files: ["c.ts"] },
      { id: "c4", files: ["d.ts"] },
    ];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.agent.phases().filter((p) => p === "rebase-fix")).toHaveLength(5);
    expect(h.log.count("git.rebaseAbort")).toBe(0);
  });

  it("plafond global d'arrêts du rebase", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.git.rebaseStops = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, files: ["a.ts"] }));
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/plus de 10 commits en conflit/);
    expect(h.agent.phases().filter((p) => p === "rebase-fix")).toHaveLength(10);
  });
});

describe("CI et reprise (push avant attente, pipeline introuvable)", () => {
  it("reprise dans la boucle CI : un correctif commité mais ni relu ni poussé est testé, relu (delta, preuves refaites) puis poussé", async () => {
    const saved = await stateAt("pushed");
    const h = harness({ config: { retro: { enabled: false } } });
    // Crash entre le commit fix(ci) et la fin de la review du delta : reviewedSha est l'ancien HEAD.
    await h.store.save({
      ...saved,
      mrIid: 5,
      mrUrl: "https://mr/5",
      ciSeen: true,
      ciGreenSha: undefined,
      reviewedSha: "sha2",
      proofsStale: true,
    });
    h.git.head = "fixci1";
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    before(h, "git.run:npm test", "agent.review");
    expect(h.git.diffRanges[0]).toEqual(["sha2", "fixci1"]);
    before(h, "agent.review", "git.push");
    before(h, "agent.verify-criteria", "git.push");
    expect(h.git.pushes[0]?.head).toBe("fixci1");
    before(h, "git.push", "gitlab.waitForPipeline:fixci1");
    expect(state.ciGreenSha).toBe("fixci1");
    expect(state.reviewedSha).toBe("fixci1");
    expect(state.proofsStale).toBe(false);
  });

  it("aucun pipeline alors que la CI a déjà tourné pour ce ticket : bloqué, pas de MR Ready", async () => {
    const saved = await stateAt("pushed");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, mrIid: 5, mrUrl: "https://mr/5", ciSeen: true });
    h.git.head = "fixci1";
    h.gitlab.pipelineOutcomes = [{ kind: "none" }];
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/pipeline introuvable pour fixci1/);
    expect(h.log.count("gitlab.markMrReady")).toBe(0);
  });

  it("projet sans CI (aucun pipeline jamais vu) : « none » vaut vert", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [{ kind: "none" }];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.ciSeen).toBeUndefined();
  });

  it("mémorise qu'un pipeline a été vu", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const state = await h.run();
    expect(state.ciSeen).toBe(true);
    expect(state.ciGreenSha).toBe(h.git.head);
  });

  it("pipeline en attente faute de runner : CI sautée, livraison, signalée dans la MR", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciNoRunner(7)];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.ciGreenSha).toBe(h.git.head);
    expect(state.ciNoRunnerPipelineUrl).toBe("https://gitlab.example.com/p/7");
    expect(h.log.count("gitlab.retryJobsAndWait")).toBe(0);
    expect(h.log.count("gitlab.latestFinishedPipeline")).toBe(0);
    expect(h.agent.phases()).not.toContain("ci-fix");
    const description = h.gitlab.mrUpdates
      .map((u) => u.patch.description)
      .filter(Boolean)
      .at(-1)!;
    expect(description).toContain("**CI non exécutée**");
    expect(description).toContain("https://gitlab.example.com/p/7");
  });

  it("jobs relancés restés en attente faute de runner : CI sautée, sans ci-fix", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed([job("e2e")])];
    h.gitlab.retryOutcomes = [ciNoRunner(8)];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.ciNoRunnerPipelineUrl).toBe("https://gitlab.example.com/p/8");
    expect(state.flakyJobs).toEqual([]);
    expect(h.agent.phases()).not.toContain("ci-fix");
  });

  it("CI verte après une CI sautée faute de runner : la mention disparaît de la MR", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({
      ...saved,
      mrIid: 5,
      mrUrl: "https://mr/5",
      ciSeen: true,
      ciGreenSha: "ancien",
      ciNoRunnerPipelineUrl: "https://gitlab.example.com/p/7",
    });
    h.git.head = "fixreview9";
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.ciNoRunnerPipelineUrl).toBeUndefined();
    const description = h.gitlab.mrUpdates
      .map((u) => u.patch.description)
      .filter(Boolean)
      .at(-1)!;
    expect(description).not.toContain("CI non exécutée");
  });

  it("état arrivé à ci_green sans sha validé (correctif non poussé) : push et CI avant la livraison", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, mrIid: 5, mrUrl: "https://mr/5", ciSeen: true, ciGreenSha: "ancien" });
    h.git.head = "fixreview9";
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    before(h, "git.push", "gitlab.waitForPipeline:fixreview9");
    before(h, "gitlab.waitForPipeline:fixreview9", "gitlab.markMrReady");
  });
});

describe("arrêt immédiat (2e Ctrl+C)", () => {
  it("transmet le signal aux sessions ; une session interrompue conserve l'état sans bloquer", async () => {
    const h = harness();
    const now = new AbortController();
    h.agent.on("implement", (req) => {
      expect(req.abortSignal).toBe(now.signal);
      throw new AgentRunError("interrompue", "implement", "aborted");
    });
    const processor = createTicketProcessor({ ...h, now: () => h.clock.now });
    const state = await processor.process(h.project, 12, { abortNow: now.signal });
    expect(state.phase).toBe("tests_written");
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(0);
    expect((await h.store.load(KEY))?.phase).toBe("tests_written");
  });
});

describe("arrêt demandé pendant une commande", () => {
  it("tests tués par le Ctrl+C : pas d'itération test/fix, état conservé, pas de blocage", async () => {
    const h = harness();
    const stop = new AbortController();
    const orig = h.git.run.bind(h.git);
    h.git.run = async (wt: string, command: string) => {
      if (command === "npm test") {
        stop.abort();
        return { exitCode: 130, output: "SIGINT", timedOut: false, durationMs: 1 };
      }
      return orig(wt, command);
    };
    const processor = createTicketProcessor({ ...h, now: () => h.clock.now });
    const state = await processor.process(h.project, 12, { signal: stop.signal });
    expect(state.phase).toBe("implemented");
    expect(state.counters.testFix).toBe(0);
    expect(h.agent.phases()).not.toContain("test-fix");
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(0);
  });

  it("erreur technique après une demande d'arrêt : état conservé", async () => {
    const h = harness();
    const stop = new AbortController();
    h.git.prepareWorktree = async () => {
      stop.abort();
      throw new Error("setup tué par SIGINT");
    };
    const processor = createTicketProcessor({ ...h, now: () => h.clock.now });
    const state = await processor.process(h.project, 12, { signal: stop.signal });
    expect(state.phase).toBe("picked");
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(0);
  });
});

describe("durée maximale : temps actif cumulé", () => {
  it("le temps où l'outil était arrêté ne compte pas", async () => {
    const saved = await stateAt("implemented");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, startedAt: "2026-11-20T06:00:00Z", activeMs: 10 * 60_000 }); // 3 jours écoulés, 10 min actives
    const state = await h.run();
    expect(state.phase).toBe("finalized");
  });

  it("état ancien sans activeMs : compté à 0", async () => {
    const saved = await stateAt("implemented");
    const h = harness({ config: { retro: { enabled: false } } });
    const { activeMs: _a, ...old } = saved;
    await h.store.save({ ...old, startedAt: "2026-11-20T06:00:00Z" });
    expect((await h.run()).phase).toBe("finalized");
  });

  it("cumule le temps des phases et bloque au-delà du plafond", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("implement", () => {
      h.clock.now = new Date(h.clock.now.getTime() + 200 * 60_000);
      return { summary: "long", testsAdjusted: [], testsPassingLocally: true };
    });
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toMatch(/durée maximale/);
    expect(state.activeMs).toBeGreaterThanOrEqual(200 * 60_000);
  });
});

describe("rebase propre et review de delta", () => {
  it("rebase sans conflit : reviewedSha = HEAD rebasé, pas de re-review", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.git.rebaseMovesHead = true;
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.reviewedSha).toMatch(/^rebased/);
    expect(h.agent.phases().filter((p) => p === "review")).toHaveLength(1);
    expect(h.log.count("git.push:force")).toBe(1);
  });

  it("correctif fix: après un rebase propre : review du delta depuis le HEAD rebasé seulement", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.git.rebaseMovesHead = true;
    h.git.testResults = [{ exitCode: 0, output: "ok", timedOut: false, durationMs: 1 }, red()];
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.git.commits.at(-1)).toBe("fix: corrige les tests (#12)");
    expect(h.git.diffRanges).toHaveLength(1);
    const [from, to] = h.git.diffRanges[0]!;
    expect(from).toMatch(/^rebased/);
    expect(to).toBe(state.reviewedSha);
    expect(h.agent.phases().filter((p) => p === "review")).toHaveLength(2);
    before(h, "agent.test-fix", "git.push:force");
  });
});

describe("preuves des critères refaites après une correction", () => {
  it("ci-fix qui ajuste un test : vérification des critères refaite, preuves les plus récentes retenues", async () => {
    const h = harness();
    h.gitlab.pipelineOutcomes = [ciFailed(), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed()];
    h.agent.on("ci-fix", () => ({
      summary: "s",
      rootCause: "assertion fragile",
      unrelatedToTicket: false,
      testsAdjusted: [{ name: "arrondit", file: "src/cart.test.ts", change: "modified", criteria: [1], explanation: "assertion stable" }],
    }));
    h.agent.on("verify-criteria", (_req, n) => ({
      proofs: [
        { index: 0, proven: true, tests: ["t"], reason: "ok" },
        { index: 1, proven: true, tests: [n === 1 ? "avant" : "après-ci-fix"], reason: "ok" },
      ],
    }));
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.agent.phases().filter((p) => p === "verify-criteria")).toHaveLength(2);
    expect(h.log.entries.lastIndexOf("agent.verify-criteria")).toBeGreaterThan(h.log.indexOf("agent.ci-fix"));
    expect(state.proofs.find((p) => p.index === 1)?.tests).toEqual(["après-ci-fix"]);
    expect(state.proofsStale).toBe(false);
  });

  it("delta qui touche un fichier de test déclaré : vérification refaite même sans testsAdjusted", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed(), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed()];
    h.git.rangeDiff = "diff --git a/src/cart.test.ts b/src/cart.test.ts\n+expect(total).toBe(3)\n";
    await h.run();
    expect(h.agent.phases().filter((p) => p === "verify-criteria")).toHaveLength(2);
  });

  it("correction sans test touché : pas de nouvelle vérification", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed(), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed()];
    h.git.rangeDiff = "diff --git a/src/cart.ts b/src/cart.ts\n+fix\n";
    await h.run();
    expect(h.agent.phases().filter((p) => p === "verify-criteria")).toHaveLength(1);
  });

  it("cases cochées d'après les preuves les plus récentes", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed(), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed()];
    h.agent.on("ci-fix", () => ({
      summary: "s",
      rootCause: "r",
      unrelatedToTicket: false,
      testsAdjusted: [{ name: "affiche", file: "src/cart.test.ts", change: "modified", criteria: [0], explanation: "e" }],
    }));
    // 1re vérification : seul [0] prouvé (le [1] devient un bloquant puis est corrigé) ; dernière : tout prouvé.
    h.agent.on("verify-criteria", (_req, n) => ({
      proofs: [
        { index: 0, proven: true, tests: ["t"], reason: "ok" },
        { index: 1, proven: n !== 1, tests: ["t"], reason: n === 1 ? "absent" : "ok" },
      ],
    }));
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.gitlab.issue.description).toContain("- [x] le total est arrondi au centime");
  });
});

describe("reprise d'un ticket bloqué : worktree recréé et travail existant", () => {
  it("supprime le worktree conservé puis le recrée depuis le remote", async () => {
    const saved = await stateAt("blocked");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, phaseBeforeBlock: "reviewed", blockedReason: "plafond" });
    mkdirSync(saved.worktreePath, { recursive: true });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    before(h, "git.removeWorktree", "git.createOrReuseWorktree");
    expect(state.recreateWorktree).toBe(false);
  });

  it("nouvel état alors qu'un worktree existe déjà : recréé aussi", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    mkdirSync(paths.worktree(KEY), { recursive: true });
    await h.run();
    before(h, "git.removeWorktree", "git.createOrReuseWorktree");
  });

  it("reprise après crash : le worktree est gardé", async () => {
    const saved = await stateAt("picked");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, recreateWorktree: false });
    mkdirSync(saved.worktreePath, { recursive: true });
    await h.run();
    const created = h.log.indexOf("git.createOrReuseWorktree");
    expect(h.log.entries.slice(0, created).some((e) => e.startsWith("git.removeWorktree"))).toBe(false);
  });

  it("branche déjà implémentée : write-tests et implement reçoivent le travail existant", async () => {
    const saved = await stateAt("blocked");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, phaseBeforeBlock: "reviewed", blockedReason: "plafond" });
    h.git.branchLog = "abc1234 feat: Afficher le total du panier (#12)\ndef5678 test: tests des critères du ticket #12\n";
    await h.run();
    const wt = h.agent.requests.find((r) => r.phase === "write-tests")!;
    expect(wt.prompt).toContain("Travail existant sur la branche");
    expect(wt.prompt).toContain("abc1234 feat: Afficher le total du panier (#12)");
    expect(wt.prompt).toContain("git log --oneline origin/main..HEAD");
    expect(h.agent.requests.find((r) => r.phase === "implement")!.prompt).toContain("Travail existant sur la branche");
  });

  it("nouvelle branche : pas de bloc « travail existant »", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await h.run();
    expect(h.agent.requests.find((r) => r.phase === "write-tests")!.prompt).not.toContain("Travail existant");
  });
});

describe("retrait du label à la prise en charge", () => {
  it("échec du retrait : ticket non démarré, pas d'état, pas de commentaire", async () => {
    const h = harness();
    h.gitlab.removeLabelError = new Error("403 Forbidden");
    await expect(h.run()).rejects.toThrow(/retrait du label « auto::ready » impossible.*403/);
    expect(await h.store.load(KEY)).toBeNull();
    expect(h.gitlab.comments).toEqual([]);
    expect(h.log.count("gitlab.setStatus")).toBe(0);
    expect(h.agent.phases()).toEqual([]);
  });

  it("échec du retrait sur un ticket bloqué : il reste bloqué tel quel", async () => {
    const saved = await stateAt("blocked");
    const h = harness();
    await h.store.save({ ...saved, blockedReason: "plafond", counters: { testFix: 5, review: 0, ci: 0 } });
    h.gitlab.removeLabelError = new Error("GitLab 500");
    await expect(h.run()).rejects.toThrow(/retrait du label/);
    const after = (await h.store.load(KEY))!;
    expect(after.phase).toBe("blocked");
    expect(after.counters.testFix).toBe(5);
    expect(h.gitlab.comments).toEqual([]);
  });
});

describe("intégration GitLab : images en échec, jobs de pipelines enfants, cochage par texte", () => {
  it("les images non téléchargées sont mentionnées dans le contexte de l'analyse", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.failedImages = [{ url: "/uploads/def/schema.png", status: 403 }];
    const state = await h.run();
    const ctx = h.agent.requests.find((r) => r.phase === "analyse")!.context ?? "";
    expect(ctx).toContain("Images non téléchargées");
    expect(ctx).toContain("/uploads/def/schema.png (HTTP 403)");
    expect(state.imagesFailed).toEqual(["/uploads/def/schema.png (HTTP 403)"]);
  });

  it("log d'un job de pipeline enfant lu dans son propre projet", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed([{ ...job("child-unit", 77), projectId: 999 }]), ciSuccess()];
    h.gitlab.retryOutcomes = [ciFailed([{ ...job("child-unit", 78), projectId: 999 }, job("unit", 79)])];
    await h.run();
    expect(h.gitlab.jobLogCalls).toEqual([
      { projectId: 999, jobId: 77 },
      { projectId: 999, jobId: 78 },
      { projectId: 7, jobId: 79 },
    ]);
  });

  it("cases cochées par texte quand la description a changé depuis l'analyse", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => {
      // Une case a été insérée en tête pendant le traitement : les index ont glissé.
      h.gitlab.issue = { ...h.gitlab.issue, description: `- [ ] nouvelle case ajoutée\n${h.gitlab.issue.description}` };
      return { title: "Total", summary: "s", changeKinds: [], uiScreens: [], dataChanges: [] };
    });
    await h.run();
    const d = h.gitlab.issue.description;
    expect(d).toContain("- [ ] nouvelle case ajoutée");
    expect(d).toContain("- [x] le bouton affiche le total");
    expect(d).toContain("- [x] le total est arrondi au centime");
    expect(d).toContain("- [ ] le design est joli");
  });
});

describe("contexte des sessions", () => {
  it("type non tranché : l'analyse charge les deux skills de type ; type par label : un seul", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await h.run();
    expect(h.agent.requests.find((r) => r.phase === "analyse")!.typeSkills).toEqual(["bug", "feature"]);
    expect(h.agent.requests.find((r) => r.phase === "write-tests")!.typeSkills).toBeUndefined();
    const h2 = harness({ config: { retro: { enabled: false } } });
    h2.gitlab.issue = { ...h2.gitlab.issue, labels: ["bug"] };
    await h2.run();
    expect(h2.agent.requests.find((r) => r.phase === "analyse")!.typeSkills).toBeUndefined();
  });

  it("le contexte donne la commande de test, le mode de test et la commande de build", async () => {
    const h = harness({ config: { retro: { enabled: false } }, project: { buildCommand: "npm run build" } });
    await h.run();
    const ctx = h.agent.requests.find((r) => r.phase === "implement")!.context ?? "";
    expect(ctx).toContain("Commande de test : `npm test`");
    expect(ctx).toContain("Mode de test : `local`");
    expect(ctx).toContain("Commande de build : `npm run build`");
  });
});

describe("mrTitle", () => {
  it("retire Draft et ajoute le numéro une seule fois", () => {
    expect(mrTitle("Draft: Total", 3)).toBe("Total (#3)");
    expect(mrTitle("Total (#3)", 3)).toBe("Total (#3)");
  });
});

describe("reprises robustes : review due, rebase interrompu, livraison idempotente", () => {
  it("avant la rédaction de la MR : preuves périmées sur un HEAD déjà vert → review du delta et vérification refaites", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({
      ...saved,
      mrIid: 5,
      mrUrl: "https://mr/5",
      ciSeen: true,
      reviewedSha: "sha2",
      ciGreenSha: "fixci1",
      proofsStale: true,
    });
    h.git.head = "fixci1";
    h.agent.on("verify-criteria", () => ({
      proofs: [
        { index: 0, proven: true, tests: ["t"], reason: "ok" },
        { index: 1, proven: true, tests: ["preuve-fraiche"], reason: "ok" },
      ],
    }));
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.git.diffRanges[0]).toEqual(["sha2", "fixci1"]);
    before(h, "agent.review", "agent.mr-writeup");
    before(h, "agent.verify-criteria", "agent.mr-writeup");
    expect(state.proofs.find((p) => p.index === 1)?.tests).toEqual(["preuve-fraiche"]);
    expect(h.gitlab.issue.description).toContain("- [x] le total est arrondi au centime");
  });

  it("rebase propre alors qu'une review de delta était due : le delta est relu avant d'être recouvert", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, mrIid: 5, mrUrl: "https://mr/5", ciSeen: true, reviewedSha: "sha2", ciGreenSha: "fixci1" });
    h.git.head = "fixci1";
    h.git.rebaseMovesHead = true;
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.git.diffRanges).toContainEqual(["sha2", "fixci1"]);
    before(h, "agent.review", "git.rebaseOnDefault");
    expect(state.reviewedSha).toMatch(/^rebased/);
  });

  it("ticket illisible : le label n'est pas retiré, aucun état créé", async () => {
    const h = harness();
    h.gitlab.getIssue = async () => {
      throw new Error("GitLab 500");
    };
    await expect(h.run()).rejects.toThrow(/GitLab 500/);
    expect(h.log.count("gitlab.removeLabel")).toBe(0);
    expect(await h.store.load(KEY)).toBeNull();
  });

  it("sauvegarde de l'état impossible après le retrait du label : le label est remis", async () => {
    const h = harness();
    h.store.save = async () => {
      throw new Error("disque plein");
    };
    await expect(h.run()).rejects.toThrow(/disque plein/);
    before(h, "gitlab.removeLabel:auto::ready", "gitlab.addLabel:auto::ready");
    expect(h.log.count("gitlab.setStatus")).toBe(0);
  });

  it("reprise d'un ticket bloqué dont l'état ne peut être sauvegardé : le label est remis", async () => {
    const saved = await stateAt("blocked");
    const h = harness();
    await h.store.save({ ...saved, blockedReason: "plafond" });
    h.store.save = async () => {
      throw new Error("EACCES");
    };
    await expect(h.run()).rejects.toThrow(/EACCES/);
    before(h, "gitlab.removeLabel:auto::ready", "gitlab.addLabel:auto::ready");
  });

  it("reprise au milieu d'un rebase (crash pendant rebase-fix) : rebase annulé puis refait, livraison", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, mrIid: 5, mrUrl: "https://mr/5", ciSeen: true, reviewedSha: "sha2", ciGreenSha: "sha2" });
    h.git.head = "sha2";
    h.git.interruptedRebase();
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    before(h, "git.rebaseAbort", "git.rebaseOnDefault");
    expect(h.git.commits.some((c) => c.startsWith("wip"))).toBe(false);
  });

  it("blocage alors qu'un rebase est resté en cours : rebase annulé avant le WIP et le push", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, mrIid: 5, mrUrl: "https://mr/5", reviewedSha: "sha2", ciGreenSha: "sha2", activeMs: 4 * 3_600_000 });
    mkdirSync(saved.worktreePath, { recursive: true });
    h.git.head = "sha2";
    h.git.interruptedRebase();
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    before(h, "git.rebaseAbort", "git.push");
    expect(h.git.pushes.map((p) => p.head)).toEqual(["sha2"]);
    expect(h.git.rebaseInProgress).toBe(false);
  });

  it("arrêt immédiat pendant la résolution d'un conflit : rebase annulé, état conservé", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.git.rebaseStops = [{ files: ["src/cart.ts"] }];
    h.agent.on("rebase-fix", () => {
      throw new AgentRunError("interrompue", "rebase-fix", "aborted");
    });
    const state = await h.run();
    expect(state.phase).toBe("ci_green");
    expect(h.git.rebaseInProgress).toBe(false);
    expect(h.log.count("gitlab.setStatus:blocked")).toBe(0);
  });

  it("blocage après une reprise d'un rebase pas encore poussé : push forcé (pendingForcePush)", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, mrIid: 5, mrUrl: "https://mr/5", pendingForcePush: true, activeMs: 4 * 3_600_000 });
    mkdirSync(saved.worktreePath, { recursive: true });
    h.git.head = "rebased7";
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(h.git.pushes).toEqual([{ force: true, head: "rebased7" }]);
  });

  it("livraison reprise après la MR Ready, worktree déjà supprimé : termine sans rebase ni nouvelle rédaction", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({
      ...saved,
      mrIid: 5,
      mrUrl: "https://mr/5",
      deliverySteps: { mrReady: true, summary: "Résumé déjà rédigé", boxesChecked: true },
    });
    h.git.headSha = async () => {
      throw new Error("worktree absent");
    };
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    for (const e of ["git.rebaseOnDefault", "agent.mr-writeup", "gitlab.markMrReady", "gitlab.updateIssueDescription"]) {
      expect(h.log.count(e), e).toBe(0);
    }
    expect(h.log.count("gitlab.setStatus:inReview")).toBe(1);
    expect(h.gitlab.comments).toHaveLength(1);
    expect(h.gitlab.comments[0]).toContain("**MR prête à relire** : https://mr/5");
    expect(state.deliverySteps).toMatchObject({
      mrReady: true,
      boxesChecked: true,
      statusSet: true,
      commented: true,
      worktreeRemoved: true,
    });
  });

  it("livraison reprise après le commentaire : pas de second commentaire ni de second statut", async () => {
    const saved = await stateAt("ci_green");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({
      ...saved,
      mrIid: 5,
      mrUrl: "https://mr/5",
      deliverySteps: { mrReady: true, summary: "s", boxesChecked: true, statusSet: true, commented: true },
    });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.gitlab.comments).toHaveLength(0);
    expect(h.log.count("gitlab.setStatus")).toBe(0);
    expect(h.log.count("git.removeWorktree")).toBe(1);
  });
});

describe("avant / après dans la MR (ADR, amendement 3)", () => {
  const uiWriteup = {
    title: "Total du panier",
    summary: "Affiche le total.",
    changeKinds: ["ui"],
    uiScreens: [{ label: "Panier", howToReach: "/cart avec deux articles" }],
    dataChanges: [],
  };

  /** Session de captures factice : écrit les fichiers demandés dans le dossier de captures du worktree. */
  function writesCaptures(files: Record<string, string>, output: Record<string, unknown>) {
    return (req: { worktreePath: string }) => {
      for (const [rel, content] of Object.entries(files)) {
        const abs = join(req.worktreePath, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      }
      return output;
    };
  }

  const finalDescription = (h: Harness): string => h.gitlab.mrUpdates.find((u) => u.patch.assignees)!.patch.description!;

  it("changement d'API : diff avant/après dans la description, sans session de captures", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => ({
      ...uiWriteup,
      changeKinds: ["endpoint"],
      uiScreens: [],
      dataChanges: [
        {
          subject: "GET /api/cart",
          kind: "endpoint",
          change: "modified",
          before: '{\n  "total": 12.3\n}',
          after: '{\n  "total": 12.30\n}',
          note: "",
        },
      ],
    }));
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(h.agent.phases()).not.toContain("ui-captures");
    expect(h.git.baseWorktrees).toEqual([]);
    expect(finalDescription(h)).toContain(
      '### `GET /api/cart` (API, modifié)\n\n```diff\n {\n-  "total": 12.3\n+  "total": 12.30\n }\n```',
    );
  });

  it("recette de lancement rendue par les captures : patch proposé sur le skill projet, sans effet sur la MR", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.agent.on(
      "ui-captures",
      writesCaptures(
        { ".sprintsaver/captures/1-apres.png": "png-b" },
        {
          captures: [{ label: "Panier", before: "", after: ".sprintsaver/captures/1-apres.png", note: "" }],
          skippedReason: "",
          launchRecipe: "- `npm run web -- --port 4801`, compte de démo `demo@shop.test`.",
        },
      ),
    );
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    const patch = readFileSync(join(paths.run(KEY), "launch-recipe.patch"), "utf8");
    expect(patch).toContain("+++ b/skills/projects/demo.md");
    expect(patch).toContain("+- `npm run web -- --port 4801`, compte de démo `demo@shop.test`.");
    expect(finalDescription(h)).not.toContain("demo@shop.test");
  });

  it("changement d'interface : worktree « avant » préparé, captures téléversées puis rendues, worktree supprimé", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.agent.on(
      "ui-captures",
      writesCaptures(
        { ".sprintsaver/captures/1-avant.png": "png-a", ".sprintsaver/captures/1-apres.png": "png-b" },
        {
          captures: [
            {
              label: "Panier",
              before: ".sprintsaver/captures/1-avant.png",
              after: ".sprintsaver/captures/1-apres.png",
              note: "Total sous la liste.",
            },
          ],
          skippedReason: "",
          launchRecipe: "",
        },
      ),
    );
    const st = await h.run();
    expect(st.phase).toBe("finalized");

    const wt = paths.worktree(KEY);
    const base = `${wt}.avant`;
    expect(h.git.baseWorktrees).toEqual([base]);
    const req = h.agent.requests.find((r) => r.phase === "ui-captures")!;
    expect(req.extraWritableRoots).toEqual([base]);
    expect(req.prompt).toContain(base);
    expect(req.prompt).toContain("/cart avec deux articles");

    before(h, "agent.mr-writeup", "git.createBaseWorktree");
    before(h, "git.createBaseWorktree", "agent.ui-captures");
    before(h, "agent.ui-captures", "gitlab.uploadFile");
    before(h, "gitlab.uploadFile", "gitlab.updateMr:assignee=42");
    before(h, "gitlab.updateMr:assignee=42", "gitlab.markMrReady");
    expect(h.log.count("git.prepareWorktree")).toBe(2);
    expect(h.git.removed).toContain(base);
    expect(existsSync(base)).toBe(false);

    expect(h.gitlab.uploads.map((u) => u.split("/").pop())).toEqual(["1-avant.png", "1-apres.png"]);
    expect(finalDescription(h)).toContain(
      "### Panier\n\n| Avant | Après |\n|---|---|\n| ![1-avant.png](/uploads/secret1/1-avant.png) | ![1-apres.png](/uploads/secret2/1-apres.png) |\n\nTotal sous la liste.",
    );
  });

  it("session de captures en échec : la MR est livrée et la description dit pourquoi", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.agent.on("ui-captures", () => {
      throw new AgentRunError("trop de tours", "ui-captures", "max_turns");
    });
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(h.gitlab.uploads).toEqual([]);
    expect(finalDescription(h)).toContain("> Captures non réalisées : échec de la session de captures (nombre maximal de tours atteint)");
    expect(finalDescription(h)).not.toContain("trop de tours");
    expect(h.git.removed).toContain(`${paths.worktree(KEY)}.avant`);
  });

  it("préparation du worktree « avant » en échec : raison courte dans la MR, sans le détail local", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.git.createBaseWorktree = async () => {
      throw new Error("fatal: /Users/dev/.sprintsaver/repos/demo: invalid reference");
    };
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(h.agent.phases()).not.toContain("ui-captures");
    const d = finalDescription(h);
    expect(d).toContain("> Captures non réalisées : échec de la préparation de la version « avant »");
    expect(d).not.toContain("/Users/dev");
  });

  it("chemins hors du dossier de captures refusés, raison de la session reprise", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.agent.on(
      "ui-captures",
      writesCaptures(
        { "src/secret.png": "x", ".sprintsaver/captures/1-apres.png": "png" },
        {
          captures: [{ label: "Panier", before: "src/secret.png", after: ".sprintsaver/captures/1-apres.png", note: "" }],
          skippedReason: "écran Paiement : authentification requise",
          launchRecipe: "",
        },
      ),
    );
    await h.run();
    expect(h.gitlab.uploads.map((u) => u.split("/").pop())).toEqual(["1-apres.png"]);
    const d = finalDescription(h);
    expect(d).toContain("| _écran inexistant avant ce changement_ | ![1-apres.png](/uploads/secret1/1-apres.png) |");
    expect(d).toContain("> Captures incomplètes : écran Paiement : authentification requise ; Panier (avant) : fichier invalide ou absent");
  });

  it("arbre de travail modifié par la session : modifications annulées avant la suite", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.agent.on("ui-captures", () => {
      h.git.dirty = true;
      return { captures: [], skippedReason: "rien", launchRecipe: "" };
    });
    await h.run();
    before(h, "agent.ui-captures", "git.discardChanges");
    before(h, "git.discardChanges", "gitlab.markMrReady");
  });

  it("captures désactivées dans la config : aucune session de captures", async () => {
    const h = harness({ config: { retro: { enabled: false }, screenshots: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(h.agent.phases()).not.toContain("ui-captures");
    expect(finalDescription(h)).not.toContain("Captures");
  });

  it("interface sans écran désigné : pas de session, raison dans la MR", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => ({ ...uiWriteup, uiScreens: [] }));
    await h.run();
    expect(h.agent.phases()).not.toContain("ui-captures");
    expect(finalDescription(h)).toContain("> Captures non réalisées : aucun écran à capturer n'a été désigné");
  });

  it("arrêt immédiat pendant les captures : rien n'est livré, le ticket reprendra", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("mr-writeup", () => uiWriteup);
    h.agent.on("ui-captures", () => {
      throw new AgentRunError("interrompue", "ui-captures", "aborted");
    });
    const st = await h.run();
    expect(st.phase).toBe("ci_green");
    expect(h.log.count("gitlab.markMrReady")).toBe(0);
    expect(h.git.removed).toContain(`${paths.worktree(KEY)}.avant`);
  });
});

// ---------------------------------------------------------------------------
// Commandes `/saver` (ADR, amendement 8)
// ---------------------------------------------------------------------------

describe("commentaire de statut", () => {
  it("créé une fois, puis mis à jour en place à chaque phase, sans polluer les commentaires", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const state = await h.run();
    expect(h.log.count("gitlab.postNote")).toBe(1);
    expect(h.log.count("gitlab.updateNote")).toBeGreaterThan(5);
    expect(state.statusNoteId).toBe(9000);
    expect(h.gitlab.statusNotes.get(9000)).toContain("✅ MR prête à relire");
    expect(h.gitlab.comments).toHaveLength(2); // prise en charge, livraison
  });

  it("note supprimée : recréée au lieu de faire échouer le ticket", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.updateNote = async () => {
      throw new Error("404");
    };
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.log.count("gitlab.postNote")).toBeGreaterThan(1);
  });

  it("GitLab en échec sur le statut : le traitement continue", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.postNote = async () => {
      throw new Error("500");
    };
    expect((await h.run()).phase).toBe("finalized");
  });
});

describe("mode plan : pause après l'analyse, puis go", () => {
  it("l'option demandée avant la prise en charge est reprise, le plan est publié et le ticket attend", async () => {
    const commandStore = new MemoryCommandStore();
    await commandStore.save(KEY, { cursor: 4, pending: { plan: true, opus: true } });
    const h = harness({ commandStore });
    const state = await h.run();
    expect(state.phase).toBe("analysed");
    expect(state.pause).toEqual({ reason: "plan" });
    expect(state.options).toEqual({ plan: true, opus: true });
    expect(h.agent.phases()).toEqual(["analyse"]);
    expect(h.gitlab.comments).toHaveLength(1);
    expect(h.gitlab.comments[0]).toContain("**Plan à valider**");
    expect(h.gitlab.statusNotes.get(9000)).toContain("⏸ plan à valider");
    expect(await commandStore.load(KEY)).toEqual({ cursor: 4 }); // options consommées, curseur gardé
  });

  it("après go, la suite se déroule sans refaire l'analyse ni se remettre en pause", async () => {
    const commandStore = new MemoryCommandStore();
    await commandStore.save(KEY, { pending: { plan: true } });
    const h = harness({ commandStore, config: { retro: { enabled: false } } });
    const paused = await h.run();
    const { pause: _pause, ...rest } = paused;
    await h.store.save({ ...rest, options: { plan: false }, guidance: ["garde l'API"] });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.agent.phases().filter((p) => p === "analyse")).toHaveLength(1);
    expect(h.agent.requests.find((r) => r.phase === "write-tests")!.context).toContain("Consignes de l'utilisateur");
    expect(h.agent.requests.find((r) => r.phase === "write-tests")!.context).toContain("garde l'API");
  });

  it("remettre le label sur un ticket en pause vaut go", async () => {
    const commandStore = new MemoryCommandStore();
    await commandStore.save(KEY, { pending: { plan: true } });
    const h = harness({ commandStore, config: { retro: { enabled: false } } });
    await h.run();
    expect((await h.run()).phase).toBe("finalized");
  });
});

describe("options du ticket : opus, no-chrome, budget", () => {
  it("opus et no-chrome s'appliquent à chaque session ; sans option, les réglages du niveau", async () => {
    const saved = await stateAt("implemented");
    const h = harness({ config: { retro: { enabled: false } } });
    await h.store.save({ ...saved, options: { opus: true, noChrome: true } });
    await h.run();
    expect(h.agent.requests.length).toBeGreaterThan(0);
    for (const r of h.agent.requests) expect(r.session).toMatchObject({ model: "claude-opus-5-5", chrome: false });

    const plain = harness({ config: { retro: { enabled: false } } });
    await plain.run();
    const mrWriteup = plain.agent.requests.find((r) => r.phase === "mr-writeup")!;
    expect(mrWriteup.session).toEqual({ model: "claude-sonnet-5-5", effort: "medium", chrome: false, maxTurns: 150 });
    expect(plain.agent.requests.find((r) => r.phase === "review")!.session.chrome).toBe(true);
  });

  it("budget : remplace la durée maximale de la config pour ce ticket", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const saved = await stateAt("analysed");
    await h.store.save({ ...saved, options: { budgetMin: 30 } });
    h.agent.on("write-tests", () => {
      h.clock.now = new Date(h.clock.now.getTime() + 45 * 60_000);
      return { tests: [], redEvidence: "", notes: "" };
    });
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedReason).toBe("durée maximale atteinte (30 min)");
  });
});

describe("niveaux d'effort (ADR, amendement 13)", () => {
  const reviewer = { plugin: "acme", name: "sécurité", skill: "Cherche les injections." };
  const withReviewer: Extensions = { checks: () => [], reviewers: () => [reviewer], emit: async () => {} };

  it("medium par défaut : comportement d'avant les niveaux (une review, reviewers des plugins, rétro)", async () => {
    const h = harness({ extensions: withReviewer });
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(st.options?.effort).toBeUndefined();
    const reviews = h.agent.requests.filter((r) => r.phase === "review");
    expect(reviews.map((r) => r.extraSkills?.length ?? 0)).toEqual([0, 1]);
    expect(h.agent.phases()).toContain("retro");
    expect(h.agent.requests.find((r) => r.phase === "implement")!.session).toEqual({
      model: "claude-opus-5-5",
      effort: "high",
      chrome: false,
      maxTurns: 150,
    });
    expect(h.gitlab.statusNotes.get(9000)).toContain("effort medium");
  });

  it("low : code sur Sonnet relu par Opus, une review sans les reviewers des plugins, ni Chrome, ni captures, ni rétro", async () => {
    const h = harness({ extensions: withReviewer, project: { effort: "low" } });
    h.agent.on("mr-writeup", () => ({
      title: "Total",
      summary: "s",
      changeKinds: ["ui"],
      uiScreens: [{ label: "Panier", howToReach: "/cart" }],
      dataChanges: [],
    }));
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    const reviews = h.agent.requests.filter((r) => r.phase === "review");
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.session).toEqual({ model: "claude-opus-5-5", effort: "high", chrome: false, maxTurns: 100 });
    expect(h.agent.phases()).not.toContain("ui-captures");
    expect(h.agent.phases()).not.toContain("retro");
    const model = (phase: string) => h.agent.requests.find((r) => r.phase === phase)!.session.model;
    expect(["write-tests", "implement", "mr-writeup"].map(model)).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5", "claude-sonnet-5-5"]);
    expect(["analyse", "verify-criteria"].map(model)).toEqual(["claude-opus-5-5", "claude-opus-5-5"]);
  });

  it("high : deux reviews indépendantes à chaque passe, Opus en effort xhigh", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    let calls = 0;
    h.agent.on("review", () => {
      calls += 1;
      // Seule la 2e session de la 1re passe voit un problème : il part quand même en correction.
      return calls === 2
        ? { findings: [{ severity: "blocking", category: "bug", description: "total négatif" }], summary: "" }
        : { findings: [], summary: "ok" };
    });
    const st = await h.run({ effort: "high" });
    expect(st.phase).toBe("finalized");
    expect(st.options?.effort).toBe("high");
    // Passe complète (2 sessions), correction, passe du delta (2 sessions).
    expect(h.agent.phases().filter((p) => p === "review")).toHaveLength(4);
    expect(h.agent.requests.find((r) => r.phase === "review-fix")!.prompt).toContain("total négatif");
    expect(h.agent.requests.find((r) => r.phase === "implement")!.session).toMatchObject({ model: "claude-opus-5-5", effort: "xhigh" });
    const facts = h.recorder.summaries.filter((s) => s.phase === "review").flatMap((s) => s.facts);
    expect(facts.some((f) => f.includes("session 2/2"))).toBe(true);
  });

  it("l'option du ticket l'emporte sur le projet, qui l'emporte sur la config", async () => {
    const saved = await stateAt("implemented");
    const h = harness({ config: { retro: { enabled: false }, effort: { default: "high", levels: {} } }, project: { effort: "low" } });
    await h.store.save({ ...saved, options: { effort: "medium" } });
    await h.run();
    // medium : une session de review en xhigh (high en low, deux sessions en high).
    expect(h.agent.requests.find((r) => r.phase === "review")!.session.effort).toBe("xhigh");
    expect(h.agent.phases().filter((p) => p === "review")).toHaveLength(1);

    const fromProject = harness({
      config: { retro: { enabled: false }, effort: { default: "high", levels: {} } },
      project: { effort: "low" },
    });
    await fromProject.run();
    expect(fromProject.agent.requests.find((r) => r.phase === "implement")!.session.model).toBe("claude-sonnet-5-5");
  });

  it("surcharges de la config : modèle d'une phase, étape et plafond d'un niveau", async () => {
    const h = harness({
      config: {
        retro: { enabled: false },
        effort: {
          default: "medium",
          levels: {
            medium: { phases: { review: { model: "claude-custom" } }, steps: { reviewSessions: 3 }, limits: { maxTurnsPerSession: 60 } },
          },
        },
      },
    });
    await h.run();
    const reviews = h.agent.requests.filter((r) => r.phase === "review");
    expect(reviews).toHaveLength(3);
    expect(reviews[0]!.session).toEqual({ model: "claude-custom", effort: "xhigh", chrome: true, maxTurns: 60 });
  });

  it("plafond atteint : le commentaire de blocage propose le niveau au-dessus, sauf au niveau high", async () => {
    const blocking = () => ({ findings: [{ severity: "blocking", category: "bug", description: "toujours faux" }], summary: "" });
    const low = harness({ config: { retro: { enabled: false } }, project: { effort: "low" } });
    low.agent.on("review", blocking);
    expect((await low.run()).phase).toBe("blocked");
    expect(low.gitlab.comments.at(-1)).toContain("plafond d'itérations de review atteint (2)");
    expect(low.gitlab.comments.at(-1)).toContain("`/saver effort medium` avant `/saver retry`");

    const high = harness({ config: { retro: { enabled: false } }, project: { effort: "high" } });
    high.agent.on("review", blocking);
    expect((await high.run()).phase).toBe("blocked");
    expect(high.gitlab.comments.at(-1)).toContain("plafond d'itérations de review atteint (5)");
    expect(high.gitlab.comments.at(-1)).not.toContain("/saver effort");
  });
});

describe("reprise par commande : retry <phase>, consigne, skip review", () => {
  async function blockedAt(h: Harness, phaseBeforeBlock: TicketState["phase"], over: Partial<TicketState> = {}): Promise<TicketState> {
    const saved = await stateAt("blocked");
    const state: TicketState = {
      ...saved,
      phaseBeforeBlock,
      blockedReason: "plafond d'itérations de review atteint (3)",
      counters: { testFix: 2, review: 3, ci: 1 },
      mrIid: undefined,
      ...over,
    };
    await h.store.save(state);
    mkdirSync(state.worktreePath, { recursive: true });
    return state;
  }

  it("retry review : repart de la review, sans refaire analyse, tests ni code, compteurs remis à zéro", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "tests_green", { resumeRequest: { kind: "retry", from: "review", guidance: "vérifie aussi les négatifs" } });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.agent.phases()).toEqual(["review", "verify-criteria", "mr-writeup"]);
    expect(state.resumeRequest).toBeUndefined();
    expect(state.resumeCount).toBe(1);
    expect(state.counters.review).toBe(0);
    expect(state.guidance).toEqual(["vérifie aussi les négatifs"]);
    expect(h.agent.requests[0]!.context).toContain("vérifie aussi les négatifs");
    expect(h.log.count("gitlab.setStatus:inProgress")).toBe(1);
    expect(h.log.count("git.createOrReuseWorktree")).toBe(0); // le worktree conservé est réutilisé
  });

  it("retry code : réécrit le code sans refaire les tests", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "tests_green", { resumeRequest: { kind: "retry", from: "code" } });
    await h.run();
    expect(h.agent.phases().slice(0, 2)).toEqual(["implement", "review"]);
    expect(h.agent.phases()).not.toContain("write-tests");
    expect(h.agent.phases()).not.toContain("analyse");
  });

  it("retry analyse : refait l'analyse et republie le plan, sur le worktree existant", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "tests_green", { resumeRequest: { kind: "retry", from: "analyse" } });
    await h.run();
    expect(h.agent.phases().slice(0, 3)).toEqual(["analyse", "write-tests", "implement"]);
    expect(h.gitlab.comments.some((c) => c.includes("Pris en charge"))).toBe(true);
    expect(h.log.count("git.removeWorktree")).toBe(1); // seulement la livraison
  });

  it("retry depuis une phase devenue hors de portée : demande abandonnée avec un commentaire, ticket inchangé", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "analysed", { resumeRequest: { kind: "retry", from: "ci" } });
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.resumeRequest).toBeUndefined();
    expect((await h.store.load(KEY))!.resumeRequest).toBeUndefined();
    expect(h.gitlab.comments.at(-1)).toContain("n'a pas encore atteint la fin de la review");
    expect(h.agent.phases()).toEqual(
      ["analyse", "write-tests", "implement", "review", "verify-criteria", "mr-writeup"].slice(0, h.agent.phases().length),
    );
    expect(h.log.count("gitlab.removeLabel")).toBe(0); // aucun va-et-vient de label pour une demande abandonnée
  });

  it("une demande de reprise périmée sur un ticket livré est retirée sans commentaire « déjà livré » répété", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const delivered = await h.run();
    await h.store.save({ ...delivered, resumeRequest: { kind: "retry" } });
    await h.run();
    expect((await h.store.load(KEY))!.resumeRequest).toBeUndefined();
    expect(h.gitlab.comments.filter((c) => c.includes("déjà été livré"))).toHaveLength(1);
    await h.run();
    expect(h.gitlab.comments.filter((c) => c.includes("déjà été livré"))).toHaveLength(2); // un par remise du label, comme avant
  });

  it("retry seul sur un ticket bloqué : comme la remise du label, avec la consigne", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "tests_green", { resumeRequest: { kind: "retry", guidance: "arrondis à l'entier" } });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(h.agent.phases()[0]).toBe("analyse");
    expect(h.agent.requests[0]!.context).toContain("arrondis à l'entier");
  });

  it("skip review : le HEAD est tenu pour relu, la livraison continue et la MR le signale", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "tests_green", { resumeRequest: { kind: "skip-review" } });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.reviewSkipped).toBe(true);
    expect(h.agent.phases()).toEqual(["mr-writeup"]);
    const description = h.gitlab.mrUpdates
      .map((u) => u.patch.description)
      .filter(Boolean)
      .at(-1)!;
    expect(description).toContain("**Review sautée**");
  });

  it("skip ci par commande : même effet que run --accept-ci", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.pipelineOutcomes = [ciFailed([job("db", 41)])];
    h.gitlab.base = basePipeline("failed");
    h.gitlab.baseFailedJobs = [job("db", 900)];
    const blocked = await h.run();
    expect(blocked.blockedByCi).toBe(true);
    await h.store.save({ ...blocked, resumeRequest: { kind: "skip-ci" } });
    const waits = h.log.count("gitlab.waitForPipeline");
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.ciAccepted).toBe(true);
    expect(state.resumeRequest).toBeUndefined();
    expect(h.log.count("gitlab.waitForPipeline")).toBe(waits);
  });

  it("skip ci devenu sans objet (le ticket n'est plus à la CI) : ignoré, la reprise suit son cours", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await blockedAt(h, "tests_green", { resumeRequest: { kind: "skip-ci" } });
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    expect(state.ciAccepted).toBeUndefined();
  });

  it("ticket interrompu : retry <phase> repart de cette phase", async () => {
    const saved = await stateAt("implemented");
    const h = harness({ config: { retro: { enabled: false } } });
    mkdirSync(saved.worktreePath, { recursive: true });
    await h.store.save({ ...saved, resumeRequest: { kind: "retry", from: "tests" } });
    await h.run();
    expect(h.agent.phases().slice(0, 2)).toEqual(["write-tests", "implement"]);
  });
});

describe("blocage : commande proposée et réponse attendue", () => {
  it("un blocage faute d'information attend la réponse de l'auteur ; un autre blocage non", async () => {
    const h = harness();
    h.agent.on("analyse", [
      { type: "feature", summary: "s", plan: [], criteria: [], precedents: [], assumptions: [], blockingQuestions: ["Quel arrondi ?"] },
    ]);
    const state = await h.run();
    expect(state.phase).toBe("blocked");
    expect(state.blockedNeedsInfo).toBe(true);
    expect(state.blockedAt).toBeDefined();
    expect(h.gitlab.comments.at(-1)).toContain("l'analyse reprend dès votre réponse");

    // La réponse relance l'analyse : le blocage précédent est oublié.
    delete h.agent.handlers.analyse;
    await h.store.save({ ...state, resumeRequest: { kind: "retry" } });
    const resumed = await h.run();
    expect(resumed.blockedNeedsInfo).toBeUndefined();
    expect(resumed.blockedAt).toBeUndefined();

    const other = harness({ config: { retro: { enabled: false } } });
    other.git.prepareWorktree = async () => {
      throw new Error("setup KO");
    };
    const blocked = await other.run();
    expect(blocked.blockedNeedsInfo).toBeUndefined();
    expect(other.gitlab.comments.at(-1)).toContain("`/saver retry`");
  });
});

describe("retouches d'une MR livrée (`/saver fix`)", () => {
  async function delivered(h: Harness): Promise<TicketState> {
    const state = await h.run();
    expect(state.phase).toBe("finalized");
    h.gitlab.comments.length = 0;
    return state;
  }

  it("corrige les fils non résolus, répond dans chacun, résout ceux corrigés et commente la MR", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const state = await delivered(h);
    h.gitlab.threads = [
      {
        id: "d1",
        notes: [{ id: 1, authorUsername: "bob", body: "renomme `x`", createdAt: "2026-11-24T10:00:00Z" }],
        file: "src/cart.ts",
        line: 3,
      },
      { id: "d2", notes: [{ id: 2, authorUsername: "bob", body: "pourquoi ce choix ?", createdAt: "2026-11-24T10:00:00Z" }] },
    ];
    h.agent.on("rework", () => ({
      summary: "variable renommée",
      threads: [
        { id: "d1", outcome: "fixed", reply: "Renommé en `total`." },
        { id: "d2", outcome: "declined", reply: "Voulu par le critère 2." },
        { id: "inconnu", outcome: "fixed", reply: "ignoré" },
      ],
      testsAdjusted: [],
    }));
    const wtPrepares = h.log.count("git.prepareWorktree");
    await h.store.save({ ...state, resumeRequest: { kind: "fix", guidance: "garde le nom public" } });
    const after = await h.run();

    expect(after.phase).toBe("finalized");
    expect(after.rework).toBeUndefined();
    expect(after.resumeRequest).toBeUndefined();
    expect(h.log.count("git.prepareWorktree")).toBe(wtPrepares + 1); // worktree recréé (supprimé à la livraison)
    expect(h.git.commits.at(-1)).toBe("fix(review): retouches demandées sur la MR (#12)");
    const rework = h.agent.requests.find((r) => r.phase === "rework")!;
    expect(rework.prompt).toContain("Fil `d1` — src/cart.ts:3");
    expect(rework.prompt).toContain("@bob : renomme `x`");
    expect(rework.prompt).toContain("garde le nom public");
    expect(h.log.entries.slice(h.log.indexOf("agent.rework")).some((e) => e.startsWith("git.push"))).toBe(true);
    expect(h.gitlab.threadReplies).toEqual([
      { id: "d1", body: "Renommé en `total`." },
      { id: "d2", body: "Voulu par le critère 2." },
    ]);
    expect(h.gitlab.resolvedThreads).toEqual(["d1"]);
    expect(h.gitlab.mrComments[0]).toContain("**Retouches poussées** · 1 corrigé · 1 contesté");
    expect(h.gitlab.mrComments[0]).toContain("variable renommée");
    expect(h.log.indexOf("gitlab.setStatus:inProgress")).toBeGreaterThan(-1);
    expect(h.gitlab.statusNotes.get(9000)).toContain("✅ MR prête à relire");
  });

  it("la description de la MR n'est pas réécrite (captures conservées)", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const state = await delivered(h);
    const updates = h.gitlab.mrUpdates.length;
    await h.store.save({ ...state, resumeRequest: { kind: "fix", guidance: "x" } });
    await h.run();
    expect(h.gitlab.mrUpdates).toHaveLength(updates);
  });

  it("tests rouges : la retouche bloque sans toucher la MR ; retry la reprend et la termine", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    const state = await delivered(h);
    const updates = h.gitlab.mrUpdates.length;
    h.git.testResults = [red(), red(), red(), red(), red(), red()];
    await h.store.save({ ...state, resumeRequest: { kind: "fix", guidance: "refactor" } });
    const blocked = await h.run();
    expect(blocked.phase).toBe("blocked");
    expect(blocked.rework).toEqual({ guidance: "refactor" });
    expect(h.gitlab.mrUpdates).toHaveLength(updates);
    expect(h.gitlab.comments.at(-1)).toContain("`/saver retry`");

    h.git.testResults = [];
    await h.store.save({ ...blocked, resumeRequest: { kind: "retry" } });
    const done = await h.run();
    expect(done.phase).toBe("finalized");
    expect(done.rework).toBeUndefined();
    expect(h.agent.requests.filter((r) => r.phase === "rework").at(-1)!.prompt).toContain("refactor");
    expect(h.gitlab.mrComments).toHaveLength(1);
  });

  it("sans demande, un ticket livré reste « déjà livré » (comportement inchangé)", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    await delivered(h);
    await h.run();
    expect(h.gitlab.comments[0]).toContain("déjà été livré");
    expect(h.gitlab.comments[0]).toContain("/saver fix");
    expect(h.agent.phases()).not.toContain("rework");
  });
});

describe("plugins (ADR, amendement 9)", () => {
  function extensions(over: Partial<Extensions> = {}): Extensions & { events: TicketEvent[] } {
    const events: TicketEvent[] = [];
    return {
      checks: () => [],
      reviewers: () => [],
      emit: async (e) => {
        events.push(e);
      },
      ...over,
      events,
    };
  }
  const green = { exitCode: 0, output: "ok", timedOut: false, durationMs: 1000 };

  it("check en échec après la commande de test : corrigé comme un test rouge, puis tout repasse", async () => {
    const ext = extensions({ checks: (p) => (p === "demo" ? [{ plugin: "acme", name: "lint", run: "npm run lint" }] : []) });
    const h = harness({ config: { retro: { enabled: false } }, extensions: ext });
    h.git.testResults = [green, { exitCode: 1, output: "src/cart.ts:3 no-unused-vars", timedOut: false, durationMs: 500 }];
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    before(h, "git.run:npm test", "git.run:npm run lint");
    const fix = h.agent.requests.find((r) => r.phase === "test-fix")!;
    expect(fix.prompt).toContain("npm run lint");
    expect(st.counters.testFix).toBe(1);
    const facts = h.recorder.summaries.filter((s) => s.phase === "tests-local").flatMap((s) => s.facts);
    expect(facts).toContain("lint (acme) : code de sortie 1");
    expect(facts.some((f) => f.startsWith("lint (acme) : vert en"))).toBe(true);
  });

  it("projet ci-only : les checks des plugins tournent quand même, sans la commande de test", async () => {
    const ext = extensions({ checks: () => [{ plugin: "acme", name: "lint", run: "npm run lint" }] });
    const h = harness({ config: { retro: { enabled: false } }, project: { testMode: "ci-only" }, extensions: ext });
    await h.run();
    expect(h.log.entries).toContain("git.run:npm run lint");
    expect(h.log.entries).not.toContain("git.run:npm test");
  });

  it("reviewer de plugin : session de review avec son angle, ses findings bloquants partent en correction", async () => {
    const ext = extensions({ reviewers: () => [{ plugin: "acme", name: "sécurité", skill: "Cherche les injections." }] });
    const h = harness({ config: { retro: { enabled: false } }, extensions: ext });
    let flagged = false;
    h.agent.on("review", (req) => {
      if (req.extraSkills?.length && !flagged) {
        flagged = true;
        return { findings: [{ severity: "blocking", category: "security", description: "requête SQL concaténée" }], summary: "" };
      }
      return { findings: [], summary: "ok" };
    });
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    const reviews = h.agent.requests.filter((r) => r.phase === "review");
    expect(reviews[1]?.extraSkills?.[0]).toMatchObject({ id: "reviewer:acme/sécurité" });
    expect(reviews[1]?.extraSkills?.[0]?.text).toContain("Cherche les injections.");
    expect(reviews[0]?.extraSkills).toBeUndefined();
    const fix = h.agent.requests.find((r) => r.phase === "review-fix")!;
    expect(fix.prompt).toContain("[sécurité] requête SQL concaténée");
  });

  it("rétro : travaille sur une copie des skills de l'utilisateur, qui restent intacts", async () => {
    const h = harness();
    mkdirSync(join(home, "user", "skills", "projects"), { recursive: true });
    writeFileSync(join(home, "user", "skills", "projects", "demo.md"), "# Projet demo\n");
    h.agent.on("retro", (req) => {
      writeFileSync(join(req.worktreePath, "skills", "projects", "demo.md"), "écrasé par la session");
      return { lessons: [], patch: "" };
    });
    await h.run();
    expect(readFileSync(join(home, "user", "skills", "projects", "demo.md"), "utf8")).toBe("# Projet demo\n");
    expect(h.agent.requests.find((r) => r.phase === "retro")?.prompt).toContain("# Projet demo");
  });

  it("événements : prise en charge puis livraison, avec le ticket et la MR", async () => {
    const ext = extensions();
    const h = harness({ config: { retro: { enabled: false } }, extensions: ext });
    await h.run();
    expect(ext.events.map((e) => e.event)).toEqual(["ticket.picked", "ticket.delivered"]);
    expect(ext.events[1]).toMatchObject({ project: "demo", iid: 12, mrUrl: expect.stringContaining("merge_requests") });
  });

  it("événement mr.reworked à la fin d'un `/saver fix` livré", async () => {
    const ext = extensions();
    const h = harness({ config: { retro: { enabled: false } }, extensions: ext });
    const state = await h.run();
    h.agent.on("rework", () => ({ summary: "ok", threads: [], testsAdjusted: [] }));
    await h.store.save({ ...state, resumeRequest: { kind: "fix", guidance: "renomme x" } });
    const after = await h.run();
    expect(after.phase).toBe("finalized");
    expect(ext.events.map((e) => e.event)).toEqual(["ticket.picked", "ticket.delivered", "mr.reworked"]);
    expect(ext.events[2]).toMatchObject({ project: "demo", iid: 12, mrUrl: expect.stringContaining("merge_requests") });
  });

  it("événement de blocage avec sa raison ; un plugin en échec ne change rien au ticket", async () => {
    const seen: TicketEvent[] = [];
    const ext = extensions({
      emit: async (e) => {
        seen.push(e);
        throw new Error("plugin cassé");
      },
    });
    const h = harness({ config: { retro: { enabled: false } }, extensions: ext });
    h.agent.on("analyse", () => ({
      type: "feature",
      summary: "s",
      plan: [],
      criteria: [],
      precedents: [],
      assumptions: [],
      blockingQuestions: ["Quel arrondi ?"],
    }));
    const st = await h.run();
    expect(st.phase).toBe("blocked");
    expect(seen.map((e) => e.event)).toEqual(["ticket.picked", "ticket.blocked"]);
    expect(seen[1]?.reason).toContain("ambiguïtés bloquantes");
  });
});

describe("précédents : solution reprise, vérification, repli (ADR, amendement 14)", () => {
  type P = {
    ref: string;
    match: "same-fix" | "doubt" | "context" | "none";
    why: string;
    mrs?: number[];
    commits?: string[];
    explicit?: boolean;
  };
  const analyseWith = (precedents: P[], plan = ["plan de l'analyse"]) => ({
    type: "bug",
    summary: "Corriger l'arrondi.",
    plan,
    criteria: [],
    precedents: precedents.map((p) => ({ mrs: [], commits: [], explicit: false, ...p })),
    assumptions: [],
    blockingQuestions: [],
  });
  const contextOf = (h: Harness, phase: string, n = 0) => h.agent.requests.filter((r) => r.phase === phase)[n]?.context ?? "";
  const DIFF = "diff --git a/src/cart.ts b/src/cart.ts\n+return Math.round(x * 100) / 100;";

  it("same-fix : le diff de la MR va à l'implémentation et à la review, annoncé sur le ticket", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.mrDiffs.set(45, DIFF);
    h.agent.on("analyse", () => analyseWith([{ ref: "#3", match: "same-fix", why: "même arrondi", mrs: [45] }]));
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(h.agent.phases()).not.toContain("precedent-check");
    expect(st.analysis?.reuse).toEqual({ refs: ["#3"], diff: expect.stringContaining("# #3 : MR !45") });
    for (const phase of ["implement", "review"]) {
      expect(contextOf(h, phase)).toContain("# Solution à reprendre");
      expect(contextOf(h, phase)).toContain("Math.round(x * 100)");
    }
    expect(contextOf(h, "mr-writeup")).not.toContain("# Solution à reprendre");
    expect(h.gitlab.comments.find((c) => c.includes("Pris en charge"))).toContain("**Solution reprise** de #3");
    expect(st.reuseStart).toBeUndefined(); // retiré aux tests verts
  });

  it("diff illisible : la solution reste reprise, avec un renvoi vers les outils", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("analyse", () => analyseWith([{ ref: "#3", match: "same-fix", why: "même arrondi", mrs: [99] }]));
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(st.analysis?.reuse?.diff).toContain("(diff indisponible : MR !99 introuvable)");
  });

  it("doubt confirmé par la vérification : solution reprise, plan révisé", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.mrDiffs.set(45, DIFF);
    h.agent.on("analyse", () =>
      analyseWith([
        { ref: "#3", match: "doubt", why: "même message d'erreur", mrs: [45] },
        { ref: "#4", match: "context", why: "même module" },
      ]),
    );
    h.agent.on("precedent-check", () => ({
      verdicts: [{ ref: "#3", match: "same-fix", why: "même cause : arrondi avant la TVA" }],
      plan: ["reprendre l'arrondi de !45", "adapter au nouveau module"],
    }));
    const st = await h.run();
    const check = h.agent.requests.find((r) => r.phase === "precedent-check");
    expect(check?.prompt).toContain("## #3");
    expect(check?.prompt).toContain("Math.round(x * 100)");
    expect(check?.prompt).not.toContain("## #4");
    expect(h.agent.phases().indexOf("precedent-check")).toBe(h.agent.phases().indexOf("analyse") + 1);
    expect(st.analysis?.precedents[0]).toMatchObject({ match: "same-fix", why: "même cause : arrondi avant la TVA" });
    expect(st.analysis?.plan).toEqual(["reprendre l'arrondi de !45", "adapter au nouveau module"]);
    expect(st.analysis?.reuse?.refs).toEqual(["#3"]);
    expect(h.log.count("gitlab.mrDiff:45")).toBe(1); // lu une fois pour la vérification et la reprise
  });

  it("doubt non confirmé, ou sans verdict : contexte, plan de l'analyse gardé", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("analyse", () =>
      analyseWith([
        { ref: "#3", match: "doubt", why: "a", commits: ["abc1234"] },
        { ref: "#5", match: "doubt", why: "b" },
      ]),
    );
    h.agent.on("precedent-check", () => ({ verdicts: [{ ref: "#3", match: "context", why: "autre cause" }], plan: ["ignoré"] }));
    const st = await h.run();
    expect(h.git.diffRanges).toContainEqual(["abc1234^", "abc1234"]);
    expect(st.analysis?.precedents.map((p) => p.match)).toEqual(["context", "context"]);
    expect(st.analysis?.reuse).toBeUndefined();
    expect(st.analysis?.plan).toEqual(["plan de l'analyse"]);
    expect(contextOf(h, "implement")).not.toContain("# Solution à reprendre");
  });

  it("niveau low : pas de vérification, les précédents douteux restent du contexte", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("analyse", () => analyseWith([{ ref: "#3", match: "doubt", why: "a", mrs: [45] }]));
    const st = await h.run({ effort: "low" });
    expect(h.agent.phases()).not.toContain("precedent-check");
    expect(h.log.count("gitlab.mrDiff")).toBe(0);
    expect(st.analysis?.precedents[0]?.match).toBe("context");
  });

  it("vérification en échec : le ticket continue, précédents en contexte", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.agent.on("analyse", () => analyseWith([{ ref: "#3", match: "doubt", why: "a" }]));
    h.agent.on("precedent-check", () => {
      throw new AgentRunError("plantage", "precedent-check", "execution_error");
    });
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(st.analysis?.precedents[0]?.match).toBe("context");
    expect(h.recorder.summaries.find((s) => s.phase === "precedent-check")?.outcome).toBe("error");
  });

  it("précédent désigné explicitement par le ticket : solution reprise sans vérification", async () => {
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.mrDiffs.set(45, DIFF);
    h.agent.on("analyse", () =>
      analyseWith([{ ref: "!45", match: "doubt", why: "le ticket dit « même correctif que !45 »", explicit: true }]),
    );
    const st = await h.run();
    expect(h.agent.phases()).not.toContain("precedent-check");
    expect(st.analysis?.precedents[0]?.match).toBe("same-fix");
    expect(st.analysis?.reuse?.diff).toContain("Math.round"); // MR lue depuis la référence
  });

  it("tests rouges au plafond avec la solution reprise : elle est écartée et l'implémentation repart de zéro", async () => {
    const h = harness({ config: { retro: { enabled: false }, effort: mediumLimits({ testFix: 1 }) } });
    h.gitlab.mrDiffs.set(45, DIFF);
    h.agent.on("analyse", () => analyseWith([{ ref: "#3", match: "same-fix", why: "même arrondi", mrs: [45] }]));
    let startSha = "";
    h.agent.on("implement", (_req, n) => {
      if (n === 1) startSha = h.git.head;
      return {
        summary: "fait",
        testsAdjusted: n === 1 ? [{ name: "t1", file: "a.test.ts", change: "added", criteria: [], explanation: "x" }] : [],
        testsPassingLocally: true,
      };
    });
    h.git.testResults = [red(), red()];
    const st = await h.run();

    expect(st.phase).toBe("finalized");
    expect(h.agent.phases().filter((p) => p === "implement")).toHaveLength(2);
    expect(h.log.count(`git.restoreTree:${startSha}`)).toBe(1);
    expect(h.git.commits).toContain("revert: écarte la solution de #3 (#12)");
    expect(h.log.indexOf("git.restoreTree")).toBeLessThan(h.log.entries.lastIndexOf("agent.implement"));
    const second = contextOf(h, "implement", 1);
    expect(second).not.toContain("# Solution à reprendre");
    expect(second).toContain("La solution de #3 a été reprise puis écartée : les tests ne passent pas avec elle après 1 correction(s).");
    expect(h.gitlab.comments.some((c) => c.includes("**Solution de #3 écartée**"))).toBe(true);
    expect(st.analysis?.precedents[0]?.match).toBe("context");
    expect(st.analysis?.reuse).toBeUndefined();
    expect(st.analysis?.reuseAbandoned?.refs).toEqual(["#3"]);
    expect(st.tests.map((t) => t.name)).not.toContain("t1"); // tests déclarés remis au point de départ
    expect(st.counters.testFix).toBe(0);
    const local = h.recorder.summaries.filter((s) => s.phase === "tests-local");
    expect(local.slice(0, 3).map((s) => s.outcome)).toEqual(["retry", "retry", "ok"]);
  });

  it("après le repli, un nouveau plafond bloque", async () => {
    const h = harness({ config: { retro: { enabled: false }, effort: mediumLimits({ testFix: 1 }) } });
    h.gitlab.mrDiffs.set(45, DIFF);
    h.agent.on("analyse", () => analyseWith([{ ref: "#3", match: "same-fix", why: "même arrondi", mrs: [45] }]));
    h.git.testResults = [red(), red(), red(), red()];
    const st = await h.run();
    expect(st.phase).toBe("blocked");
    expect(st.blockedReason).toMatch(/test\/fix/);
    expect(h.log.count("git.restoreTree")).toBe(1);
  });

  it("ticket repris après un repli : la nouvelle analyse ne reprend pas la solution écartée", async () => {
    const saved = await stateAt("blocked");
    const h = harness({ config: { retro: { enabled: false } } });
    h.gitlab.mrDiffs.set(45, DIFF);
    await h.store.save({
      ...saved,
      phaseBeforeBlock: "implemented",
      blockedReason: "plafond",
      analysis: { ...saved.analysis!, reuseAbandoned: { refs: ["#3"], reason: "les tests ne passent pas" } },
      reuseStart: { sha: "vieux", tests: [] },
    });
    h.agent.on("analyse", () =>
      analyseWith([
        { ref: "#3", match: "same-fix", why: "même arrondi", mrs: [45] },
        { ref: "#6", match: "doubt", why: "autre piste" },
      ]),
    );
    h.agent.on("precedent-check", () => ({ verdicts: [{ ref: "#6", match: "context", why: "non" }], plan: [] }));
    const st = await h.run();
    expect(st.phase).toBe("finalized");
    expect(st.analysis?.precedents.map((p) => p.match)).toEqual(["context", "context"]);
    expect(st.analysis?.reuse).toBeUndefined();
    expect(st.analysis?.reuseAbandoned?.refs).toEqual(["#3"]);
    expect(h.agent.requests.find((r) => r.phase === "precedent-check")?.prompt).not.toContain("## #3");
    expect(h.log.count("git.restoreTree")).toBe(0);
  });
});
