import { describe, expect, it } from "vitest";
import type { Note, TicketState } from "../../src/contracts.js";
import type { Config } from "../../src/config/schema.js";
import { SIGNATURE } from "../../src/domain/comments.js";
import { createCommandService, type CommandService, type RunControl } from "../../src/engine/commands.js";
import { nextTicket } from "../../src/engine/queue.js";
import { CallLog, FakeGit, FakeGitLab, MemoryCommandStore, MemoryStore, makeConfig } from "../helpers/fakes.js";

const NOW = new Date("2026-11-24T12:00:00Z");

function state(over: Partial<TicketState> = {}): TicketState {
  return {
    version: 1,
    key: "demo-12",
    projectName: "demo",
    projectId: 7,
    iid: 12,
    title: "Afficher le total",
    webUrl: "https://gitlab.example.com/team/demo/-/issues/12",
    phase: "blocked",
    phaseBeforeBlock: "tests_green",
    blockedReason: "plafond d'itérations de review atteint (3)",
    branch: "sprintsaver/12-total",
    worktreePath: "/wt/demo-12",
    startedAt: "2026-11-24T08:00:00Z",
    updatedAt: "2026-11-24T09:00:00Z",
    resumeCount: 0,
    counters: { testFix: 0, review: 3, ci: 0 },
    tests: [],
    nits: [],
    proofs: [],
    flakyJobs: [],
    analysis: {
      type: "feature",
      typeSource: "labels",
      summary: "s",
      plan: [],
      criteria: [],
      precedents: [],
      assumptions: [],
      blockingQuestions: [],
    },
    ...over,
  };
}

const note = (id: number, author: string, body: string, createdAt = "2026-11-24T10:00:00Z"): Note => ({
  id,
  authorUsername: author,
  body,
  createdAt,
});

interface H {
  gitlab: FakeGitLab;
  git: FakeGit;
  store: MemoryStore;
  commandStore: MemoryCommandStore;
  service: CommandService;
  config: Config;
  log: CallLog;
}

function harness(opts: { config?: Partial<Config>; state?: TicketState | null } = {}): H {
  const log = new CallLog();
  const gitlab = new FakeGitLab(log);
  const git = new FakeGit(log);
  const store = new MemoryStore();
  const commandStore = new MemoryCommandStore();
  const config = makeConfig(opts.config);
  const initial = opts.state === undefined ? state() : opts.state;
  if (initial) store.states.set(initial.key, initial);
  gitlab.notes = [];
  const service = createCommandService({ config, gitlab, git, store, commandStore, now: () => NOW });
  return { gitlab, git, store, commandStore, service, config, log };
}

const reactionsOf = (h: H) => h.gitlab.reactions.map((r) => `${r.noteId}:${r.emoji}`);

describe("autorisation et lecture", () => {
  it("l'utilisateur de l'outil peut commander : demande de reprise posée, ✅ sur le commentaire", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver retry arrondis à l'entier")];
    expect(await h.service.poll()).toBe(1);
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "retry", from: undefined, guidance: "arrondis à l'entier" });
    expect(reactionsOf(h)).toEqual(["1:white_check_mark"]);
    expect(h.gitlab.comments).toEqual([]);
  });

  it("un autre utilisateur est refusé (⛔), sauf s'il figure dans commands.allowedUsers", async () => {
    const refused = harness();
    refused.gitlab.notes = [note(1, "mallory", "/saver retry")];
    await refused.service.poll();
    expect((await refused.store.load("demo-12"))!.resumeRequest).toBeUndefined();
    expect(reactionsOf(refused)).toEqual(["1:no_entry"]);

    const allowed = harness({ config: { commands: { enabled: true, allowedUsers: ["Carol"], livePollSec: 30 } } });
    allowed.gitlab.notes = [note(1, "carol", "/saver retry")];
    await allowed.service.poll();
    expect((await allowed.store.load("demo-12"))!.resumeRequest).toMatchObject({ kind: "retry" });
  });

  it("les commentaires signés de l'outil et les commandes dans du code ne déclenchent rien", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", `Répondez \`/saver retry\`\n/saver retry\n\n${SIGNATURE}`), note(2, "me", "```\n/saver retry\n```")];
    expect(await h.service.poll()).toBe(0);
    expect((await h.store.load("demo-12"))!.resumeRequest).toBeUndefined();
    expect(h.gitlab.reactions).toEqual([]);
  });

  it("un commentaire n'est exécuté qu'une fois : le curseur survit aux passages suivants", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver status")];
    await h.service.poll();
    await h.service.poll();
    expect(h.gitlab.comments).toHaveLength(1);
    expect(h.gitlab.reactions).toHaveLength(1);
    expect((await h.commandStore.load("demo-12")).cursor).toBe(1);
    h.gitlab.notes.push(note(2, "me", "/saver help"));
    await h.service.poll();
    expect(h.gitlab.comments).toHaveLength(2);
  });

  it("commandes désactivées : rien n'est lu", async () => {
    const h = harness({ config: { commands: { enabled: false, allowedUsers: [], livePollSec: 30 } } });
    h.gitlab.notes = [note(1, "me", "/saver retry")];
    expect(await h.service.poll()).toBe(0);
    expect(h.gitlab.reactions).toEqual([]);
  });

  it("commande inconnue : ❌ et réponse qui renvoie à l'aide", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver danse")];
    await h.service.poll();
    expect(reactionsOf(h)).toEqual(["1:x"]);
    expect(h.gitlab.comments[0]).toContain("commande inconnue : `danse`");
    expect(h.gitlab.comments[0]).toContain("/saver help");
    expect(h.gitlab.comments[0]).toContain(SIGNATURE);
  });

  it("un ticket de la file sans état est lu aussi", async () => {
    const h = harness({ state: null });
    h.gitlab.queue = [{ project: h.config.projects[0]!, iid: 12, title: "t", labeledAt: "1" }];
    h.gitlab.notes = [note(1, "me", "/saver plan\n/saver budget 2h\n/saver opus")];
    await h.service.poll();
    expect((await h.commandStore.load("demo-12")).pending).toEqual({ plan: true, budgetMin: 120, opus: true });
    expect(h.gitlab.comments[0]).toContain("Mode plan : enregistré, appliqué à la prise en charge.");
  });
});

describe("retry, skip, go", () => {
  it("retry depuis une phase impossible : refusé avec la raison", async () => {
    const h = harness({ state: state({ phaseBeforeBlock: "implemented" }) });
    h.gitlab.notes = [note(1, "me", "/saver retry review")];
    await h.service.poll();
    expect(reactionsOf(h)).toEqual(["1:x"]);
    expect(h.gitlab.comments[0]).toContain("Impossible de repartir de « review »");
    expect((await h.store.load("demo-12"))!.resumeRequest).toBeUndefined();
  });

  it("retry sur un ticket livré renvoie vers fix et restart ; sans état, vers le label", async () => {
    const delivered = harness({ state: state({ phase: "finalized", mrIid: 5 }) });
    delivered.gitlab.notes = [note(1, "me", "/saver retry")];
    await delivered.service.poll();
    expect(delivered.gitlab.comments[0]).toContain("/saver fix");

    const none = harness({ state: null });
    none.gitlab.queue = [{ project: none.config.projects[0]!, iid: 12, title: "t", labeledAt: "1" }];
    none.gitlab.notes = [note(1, "me", "/saver retry")];
    await none.service.poll();
    expect(none.gitlab.comments[0]).toContain("mettez le label");
  });

  it("skip ci seulement à l'étape CI ; skip review seulement entre tests verts et livraison", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver skip ci"), note(2, "me", "/saver skip review")];
    await h.service.poll();
    expect(reactionsOf(h)).toEqual(["1:x", "2:white_check_mark"]);
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "skip-review" });

    const ci = harness({ state: state({ phaseBeforeBlock: "pushed", blockedByCi: true }) });
    ci.gitlab.notes = [note(1, "me", "/saver skip ci")];
    await ci.service.poll();
    expect((await ci.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "skip-ci" });
  });

  it("go lève la pause du plan, désactive l'option plan et garde la consigne", async () => {
    const h = harness({ state: state({ phase: "analysed", pause: { reason: "plan" }, options: { plan: true, opus: true } }) });
    h.gitlab.notes = [note(1, "me", "/saver go garde l'API existante")];
    await h.service.poll();
    const after = (await h.store.load("demo-12"))!;
    expect(after.pause).toBeUndefined();
    expect(after.options).toEqual({ plan: false, opus: true });
    expect(after.guidance).toEqual(["garde l'API existante"]);
  });

  it("go sans pause : refusé", async () => {
    const h = harness({ state: state({ phase: "implemented" }) });
    h.gitlab.notes = [note(1, "me", "/saver go")];
    await h.service.poll();
    expect(reactionsOf(h)).toEqual(["1:x"]);
  });
});

describe("options, next, restart, status", () => {
  it("les options s'écrivent dans l'état d'un ticket à l'arrêt ; refusées une fois livré", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    h.gitlab.notes = [note(1, "me", "/saver no-chrome\n/saver budget 90m")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.options).toEqual({ noChrome: true, budgetMin: 90 });

    const done = harness({ state: state({ phase: "finalized", mrIid: 5 }) });
    done.gitlab.notes = [note(1, "me", "/saver opus")];
    await done.service.poll();
    expect(reactionsOf(done)).toEqual(["1:x"]);
  });

  it("next passe le ticket en tête de file ; le moteur le choisit avant les autres", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    await h.store.save(
      state({ key: "demo-3", iid: 3, phase: "implemented", phaseBeforeBlock: undefined, updatedAt: "2026-11-24T07:00:00Z" }),
    );
    const notes = [note(1, "me", "/saver next")];
    h.gitlab.getIssueNotes = async (_projectId: number, iid: number) => (iid === 12 ? notes : []);
    await h.service.poll();
    const record = await h.commandStore.load("demo-12");
    expect(record.priority).toBe(NOW.getTime());
    const next = await nextTicket({ config: h.config, gitlab: h.gitlab, store: h.store, commandStore: h.commandStore });
    expect(next).toMatchObject({ iid: 12, source: "resume" });
    await h.service.afterProcess("demo-12");
    expect((await h.commandStore.load("demo-12")).priority).toBeUndefined();
    expect(await nextTicket({ config: h.config, gitlab: h.gitlab, store: h.store, commandStore: h.commandStore })).toMatchObject({
      iid: 3,
    });
  });

  it("restart demande confirmation, puis supprime branche, worktree et état et remet le label", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver restart")];
    await h.service.poll();
    expect(h.gitlab.comments[0]).toContain("/saver restart confirm");
    expect(h.gitlab.deletedBranches).toEqual([]);
    expect(await h.store.load("demo-12")).not.toBeNull();

    h.gitlab.notes.push(note(2, "me", "/saver restart confirm"));
    await h.service.poll();
    expect(h.gitlab.deletedBranches).toEqual(["sprintsaver/12-total"]);
    expect(h.git.removed).toContain("/wt/demo-12");
    expect(await h.store.load("demo-12")).toBeNull();
    expect(h.log.entries).toContain("gitlab.addLabel:auto::ready");
  });

  it("status répond avec l'état du ticket et la cause du blocage", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver status")];
    await h.service.poll();
    const reply = h.gitlab.comments[0]!;
    expect(reply).toContain("⛔ bloqué");
    expect(reply).toContain("> plafond d'itérations de review atteint (3)");
    expect(reply).toContain("effort medium");
    expect(reply).toContain("review 3/3");
  });

  it("effort : niveau posé sur un ticket à l'arrêt ou en attente ; status montre ses plafonds", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "me", "/saver effort high\n/saver status")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.options).toEqual({ effort: "high" });
    expect(h.gitlab.comments.join("\n")).toContain("Niveau d'effort high : enregistré.");
    expect(h.gitlab.comments.at(-1)).toContain("effort high");
    expect(h.gitlab.comments.at(-1)).toContain("review 3/5");

    const queued = harness({ state: null });
    queued.gitlab.queue = [{ project: queued.config.projects[0]!, iid: 12, title: "t", labeledAt: "1" }];
    queued.gitlab.notes = [note(1, "me", "/saver effort low")];
    await queued.service.poll();
    expect((await queued.commandStore.load("demo-12")).pending).toEqual({ effort: "low" });
  });
});

describe("ticket en cours de traitement, stop et abort", () => {
  function control(): RunControl & { calls: string[] } {
    const calls: string[] = [];
    return { calls, stop: () => calls.push("stop"), abort: () => calls.push("abort") };
  }

  it("stop interrompt le traitement après la phase, puis la pause est posée à la fin", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    const c = control();
    h.service.registerRun("demo-12", c);
    h.gitlab.notes = [note(1, "me", "/saver stop")];
    await h.service.poll();
    expect(c.calls).toEqual(["stop"]);
    expect(h.gitlab.comments[0]).toContain("pause à la fin de la phase en cours");
    expect((await h.store.load("demo-12"))!.pause).toBeUndefined(); // pas d'écriture pendant le traitement
    await h.service.afterProcess("demo-12");
    expect((await h.store.load("demo-12"))!.pause).toEqual({ reason: "stop" });
  });

  it("abort interrompt tout de suite la session en cours", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    const c = control();
    h.service.registerRun("demo-12", c);
    h.gitlab.notes = [note(1, "me", "/saver abort")];
    await h.service.poll();
    expect(c.calls).toEqual(["abort"]);
  });

  it("les autres commandes d'un ticket qui tourne sont refusées avec la phase atteinte", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    h.service.registerRun("demo-12", control());
    h.gitlab.notes = [note(1, "me", "/saver retry")];
    await h.service.poll();
    expect(reactionsOf(h)).toEqual(["1:x"]);
    expect(h.gitlab.comments[0]).toContain("Ticket en cours de traitement (phase « implemented »)");
    expect((await h.store.load("demo-12"))!.resumeRequest).toBeUndefined();
  });

  it("status d'un ticket qui tourne montre la phase en cours ; la fin de traitement retire le ticket", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    const unregister = h.service.registerRun("demo-12", control());
    h.gitlab.notes = [note(1, "me", "/saver status")];
    await h.service.poll();
    expect(h.gitlab.comments[0]).toContain("⏳ en cours");
    unregister();
    h.gitlab.notes.push(note(2, "me", "/saver retry"));
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toMatchObject({ kind: "retry" });
  });

  it("stop sur un ticket à l'arrêt le met en pause", async () => {
    const h = harness({ state: state({ phase: "implemented", phaseBeforeBlock: undefined }) });
    h.gitlab.notes = [note(1, "me", "/saver stop")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.pause).toEqual({ reason: "stop" });
  });
});

describe("MR : fix et lecture des commentaires de la MR", () => {
  const delivered = () =>
    state({ phase: "finalized", phaseBeforeBlock: undefined, blockedReason: undefined, mrIid: 5, updatedAt: "2026-11-23T10:00:00Z" });

  it("fix depuis la MR avec des fils non résolus : demande posée, ✅ sur le commentaire de la MR", async () => {
    const h = harness({ state: delivered() });
    h.gitlab.threads = [{ id: "d1", notes: [note(50, "bob", "renomme x")], file: "src/a.ts", line: 3 }];
    h.gitlab.mrNotes = [note(7, "me", "/saver fix")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "fix", guidance: undefined });
    expect(h.gitlab.reactions).toEqual([{ target: { kind: "mr", projectId: 7, iid: 5 }, noteId: 7, emoji: "white_check_mark" }]);
    expect((await h.commandStore.load("demo-12")).mrCursor).toBe(7);
  });

  it("fix sans fil ni consigne : refusé, la réponse est postée sur la MR", async () => {
    const h = harness({ state: delivered() });
    h.gitlab.mrNotes = [note(7, "me", "/saver fix")];
    await h.service.poll();
    expect(reactionsOf(h)).toEqual(["7:x"]);
    expect(h.gitlab.mrComments[0]).toContain("aucun fil non résolu");
    expect(h.gitlab.comments).toEqual([]);
  });

  it("fix avec une consigne suffit sans fil ; fix sur un ticket non livré est refusé", async () => {
    const h = harness({ state: delivered() });
    h.gitlab.notes = [note(1, "me", "/saver fix ajoute un test de non-régression")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "fix", guidance: "ajoute un test de non-régression" });

    const blocked = harness();
    blocked.gitlab.notes = [note(1, "me", "/saver fix x")];
    await blocked.service.poll();
    expect(reactionsOf(blocked)).toEqual(["1:x"]);
  });

  it("un ticket livré depuis plus de 14 jours n'est plus écouté", async () => {
    const h = harness({ state: { ...delivered(), updatedAt: "2026-10-01T10:00:00Z" } });
    h.gitlab.mrNotes = [note(7, "me", "/saver fix x")];
    expect(await h.service.poll()).toBe(0);
  });
});

describe("reprise automatique sur réponse", () => {
  const needsInfo = (over: Partial<TicketState> = {}) =>
    state({
      blockedNeedsInfo: true,
      blockedReason: "ambiguïtés",
      phaseBeforeBlock: "analysed",
      blockedAt: "2026-11-24T09:00:00Z",
      updatedAt: "2026-11-24T09:00:00Z",
      ...over,
    });

  it("la réponse de l'auteur du ticket après le blocage relance l'analyse, sans commande, et réveille la boucle", async () => {
    const h = harness({ state: needsInfo() });
    h.gitlab.notes = [note(1, "alice", "On arrondit au centime.", "2026-11-24T09:30:00Z")];
    expect(await h.service.poll()).toBe(1);
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "retry" });
    expect(reactionsOf(h)).toEqual(["1:eyes"]);
  });

  it("la date du blocage fait foi, pas la dernière sauvegarde de l'état (rétro, option posée ensuite)", async () => {
    const h = harness({ state: needsInfo({ updatedAt: "2026-11-24T09:45:00Z" }) });
    h.gitlab.notes = [
      note(1, "alice", "On arrondit au centime.", "2026-11-24T09:30:00Z"),
      note(2, "me", "/saver opus", "2026-11-24T09:40:00Z"),
    ];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "retry" });
  });

  it("une réponse lue pendant la rétro (ticket encore en cours) relance le ticket une fois le traitement fini", async () => {
    const h = harness({ state: needsInfo() });
    const unregister = h.service.registerRun("demo-12", { stop() {}, abort() {} });
    h.gitlab.notes = [note(1, "alice", "On arrondit au centime.", "2026-11-24T09:30:00Z")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toBeUndefined();
    unregister();
    expect(await h.service.poll()).toBe(1);
    expect((await h.store.load("demo-12"))!.resumeRequest).toEqual({ kind: "retry" });
  });

  it("une réponse antérieure au blocage, signée par l'outil ou d'un tiers ne relance rien", async () => {
    const h = harness({ state: needsInfo() });
    h.gitlab.notes = [
      note(1, "alice", "Avant le blocage", "2026-11-24T08:00:00Z"),
      note(2, "me", `Question\n\n${SIGNATURE}`, "2026-11-24T09:30:00Z"),
      note(3, "mallory", "Je réponds à la place", "2026-11-24T09:40:00Z"),
    ];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toBeUndefined();
  });

  it("pas de relance pour un blocage qui n'attend pas d'information", async () => {
    const h = harness();
    h.gitlab.notes = [note(1, "alice", "Un commentaire", "2026-11-24T09:30:00Z")];
    await h.service.poll();
    expect((await h.store.load("demo-12"))!.resumeRequest).toBeUndefined();
  });
});
