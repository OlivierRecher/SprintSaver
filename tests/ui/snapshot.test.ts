import { describe, expect, it } from "vitest";
import type { PhaseSummary, TicketState } from "../../src/contracts.js";
import { newTicketState } from "../../src/state/store.js";
import { type QueueSnapshot, type SnapshotDeps, buildSnapshot } from "../../src/ui/snapshot.js";
import type { SessionInfo } from "../../src/ui/session.js";
import { MemoryCommandStore, MemoryRecorder, MemoryStore, makeConfig } from "../helpers/fakes.js";

const NOW = new Date("2026-12-15T10:00:00Z");

function state(iid: number, over: Partial<TicketState> = {}): TicketState {
  return newTicketState({
    key: `demo-${iid}`,
    projectName: "demo",
    projectId: 7,
    iid,
    title: `Ticket ${iid}`,
    webUrl: `https://gitlab.example.com/team/demo/-/issues/${iid}`,
    branch: `sprintsaver/${iid}`,
    worktreePath: "/tmp/wt",
    startedAt: "2026-12-15T08:00:00Z",
    updatedAt: "2026-12-15T09:00:00Z",
    ...over,
  });
}

const summary = (key: string, phase: PhaseSummary["phase"], iteration: number, over: Partial<PhaseSummary> = {}): PhaseSummary => ({
  ticketKey: key,
  phase,
  iteration,
  startedAt: "2026-12-15T08:10:00Z",
  durationMs: 60_000,
  outcome: "ok",
  costUsd: 0.5,
  facts: [`fait ${phase}`],
  ...over,
});

function deps(over: Partial<SnapshotDeps> = {}) {
  const store = new MemoryStore();
  const recorder = new MemoryRecorder();
  const commandStore = new MemoryCommandStore();
  const sessions = new Map<string, SessionInfo>();
  const d: SnapshotDeps = {
    config: makeConfig(),
    store,
    recorder,
    commandStore,
    queue: (): QueueSnapshot => ({ status: "ok", items: [], fetchedAt: NOW.toISOString() }),
    lock: () => ({ pid: 123, startedAt: "2026-12-15T07:00:00Z", command: "watch" }),
    session: async (key) => sessions.get(key) ?? null,
    posted: () => [],
    actions: { enabled: true, username: "me" },
    now: () => NOW,
    ...over,
  };
  return { d, store, recorder, commandStore, sessions };
}

describe("buildSnapshot", () => {
  it("le ticket qui tourne : étapes faites avec leur durée, étape en cours, session en direct", async () => {
    const { d, store, recorder, sessions } = deps();
    await store.save(state(1, { phase: "implemented", counters: { testFix: 2, review: 0, ci: 0 } }));
    recorder.summaries.push(
      summary("demo-1", "analyse", 1, { durationMs: 112_000 }),
      summary("demo-1", "write-tests", 1),
      summary("demo-1", "implement", 1, { durationMs: 400_000 }),
      summary("demo-1", "test-fix", 1, { costUsd: 1 }),
      // Résumé d'un passage antérieur au démarrage du ticket : ignoré.
      summary("demo-1", "retro", 1, { startedAt: "2026-12-14T08:00:00Z", costUsd: 9 }),
    );
    sessions.set("demo-1", {
      phase: "test-fix",
      iteration: 2,
      lastAt: "2026-12-15T09:59:00Z",
      actions: [{ tool: "Bash", detail: "npm test" }],
    });

    const snap = await buildSnapshot(d);
    const [t] = snap.active;
    expect(snap.watch).toMatchObject({ running: true, pid: 123, command: "watch" });
    expect(t).toMatchObject({ key: "demo-1", status: "running", runningPhase: "tests_green" });
    expect(t?.stages.map((s) => [s.label, s.state])).toEqual([
      ["Analyse", "done"],
      ["Tests", "done"],
      ["Code", "current"],
      ["Review", "todo"],
      ["CI", "todo"],
      ["Livraison", "todo"],
    ]);
    expect(t?.stages[2]?.durationMs).toBe(460_000);
    expect(t?.costUsd).toBeCloseTo(2.5);
    expect(t?.session?.phase).toBe("test-fix");
    expect(t?.actions.map((a) => a.id)).toEqual(["stop", "abort"]);
  });

  it("une session dont le résumé est écrit n'est plus en direct", async () => {
    const { d, store, recorder, sessions } = deps();
    await store.save(state(1, { phase: "reviewed" }));
    recorder.summaries.push(summary("demo-1", "review", 1));
    sessions.set("demo-1", { phase: "review", iteration: 1, lastAt: "2026-12-15T09:00:00Z", actions: [] });
    const snap = await buildSnapshot(d);
    expect(snap.active[0]?.session).toBeUndefined();
  });

  it("sans watch, un ticket en cours attend sa reprise et ses actions le mettent en pause", async () => {
    const { d, store } = deps({ lock: () => null });
    await store.save(state(1, { phase: "analysed" }));
    const snap = await buildSnapshot(d);
    expect(snap.watch.running).toBe(false);
    expect(snap.active[0]).toMatchObject({ status: "waiting" });
    expect(snap.active[0]?.actions.map((a) => a.id)).toEqual(["stop"]);
  });

  it("`run projet#iid` désigne le ticket qui tourne", async () => {
    const { d, store } = deps({ lock: () => ({ pid: 9, startedAt: "x", command: "run demo#2" }) });
    await store.save(state(1, { phase: "analysed", updatedAt: "2026-12-15T09:59:00Z" }));
    await store.save(state(2, { phase: "analysed", updatedAt: "2026-12-15T08:00:00Z" }));
    const snap = await buildSnapshot(d);
    expect(snap.active.map((t) => [t.key, t.status])).toEqual([
      ["demo-2", "running"],
      ["demo-1", "waiting"],
    ]);
  });

  it("à débloquer : blocage (raison et questions) et plan à valider ; livrés à part", async () => {
    const { d, store } = deps();
    await store.save(
      state(3, {
        phase: "blocked",
        phaseBeforeBlock: "analysed",
        blockedReason: "informations manquantes\nDétail sur deux lignes.",
        blockedNeedsInfo: true,
        analysis: {
          type: "feature",
          typeSource: "labels",
          summary: "",
          plan: [],
          criteria: [{ index: 0, text: "a", checkedInitially: false, testable: true }],
          precedents: [],
          assumptions: [],
          blockingQuestions: ["Arrondi au centime ?"],
        },
      }),
    );
    await store.save(state(4, { phase: "analysed", pause: { reason: "plan" } }));
    await store.save(state(5, { phase: "finalized", mrIid: 12, mrUrl: "https://gitlab.example.com/mr/12" }));
    const snap = await buildSnapshot(d);
    const blocked = snap.attention.find((t) => t.key === "demo-3");
    expect(blocked).toMatchObject({
      status: "blocked",
      blockedReason: "informations manquantes",
      blockedDetail: "Détail sur deux lignes.",
      questions: ["Arrondi au centime ?"],
      criteria: { total: 1, testable: 1, proven: 0 },
    });
    expect(blocked?.stages.map((s) => s.state)).toEqual(["done", "blocked", "todo", "todo", "todo", "todo"]);
    expect(snap.attention.find((t) => t.key === "demo-4")?.status).toBe("plan");
    expect(snap.delivered.map((t) => t.key)).toEqual(["demo-5"]);
    expect(snap.active).toEqual([]);
  });

  it("file : tickets déjà pris retirés, prioritaires d'abord dans l'ordre des demandes, options en attente", async () => {
    const queue: QueueSnapshot = {
      status: "ok",
      fetchedAt: NOW.toISOString(),
      items: [10, 11, 12, 1].map((iid) => ({
        project: "demo",
        iid,
        title: `T${iid}`,
        webUrl: `u${iid}`,
        labeledAt: "2026-12-15T07:00:00Z",
      })),
    };
    const { d, store, commandStore } = deps({ queue: () => queue });
    await store.save(state(1, { phase: "analysed" }));
    await commandStore.save("demo-12", { priority: 2 });
    await commandStore.save("demo-11", { priority: 1, pending: { plan: true } });
    const snap = await buildSnapshot(d);
    if (snap.queue.status !== "ok") throw new Error("file attendue");
    expect(snap.queue.items.map((q) => [q.iid, q.priority, q.options])).toEqual([
      [11, true, ["plan à valider"]],
      [12, true, []],
      [10, false, []],
    ]);
    expect(snap.queue.items[0]?.actions.map((a) => a.id)).toEqual([]);
    expect(snap.queue.items[2]?.actions.map((a) => a.id)).toEqual(["next", "plan"]);
  });

  it("une commande postée reste affichée, marquée lue quand watch a passé le commentaire", async () => {
    const posted = [{ key: "demo-3", noteId: 50, label: "Relancer", at: NOW.toISOString() }];
    const { d, store, commandStore } = deps({ posted: () => posted });
    await store.save(state(3, { phase: "blocked" }));
    expect((await buildSnapshot(d)).attention[0]?.pending).toEqual([{ label: "Relancer", at: NOW.toISOString(), read: false }]);
    await commandStore.save("demo-3", { cursor: 50 });
    expect((await buildSnapshot(d)).attention[0]?.pending[0]?.read).toBe(true);
  });

  it("actions coupées : aucune action proposée, la raison est transmise", async () => {
    const { d, store } = deps({ actions: { enabled: false, reason: "compte non écouté" } });
    await store.save(state(3, { phase: "blocked" }));
    const snap = await buildSnapshot(d);
    expect(snap.actions).toEqual({ enabled: false, reason: "compte non écouté" });
    expect(snap.attention[0]?.actions).toEqual([]);
  });

  it("les tickets d'un projet retiré de la config sont ignorés", async () => {
    const { d, store } = deps();
    await store.save(state(1, { projectName: "ancien", key: "ancien-1" }));
    const snap = await buildSnapshot(d);
    expect(snap.active).toEqual([]);
  });
});
