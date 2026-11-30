import { describe, expect, it } from "vitest";
import type { TicketState } from "../../src/contracts.js";
import type { ProjectConfig } from "../../src/config/schema.js";
import { nextTicket } from "../../src/engine/queue.js";
import { runWatch } from "../../src/engine/watch.js";
import type { CommandService, RunControl } from "../../src/engine/commands.js";
import { CallLog, FakeGitLab, MemoryCommandStore, MemoryStore, makeConfig, makeProject } from "../helpers/fakes.js";

function state(over: Partial<TicketState>): TicketState {
  return {
    version: 1,
    key: "demo-1",
    projectName: "demo",
    projectId: 7,
    iid: 1,
    title: "t",
    webUrl: "u",
    phase: "implemented",
    branch: "b",
    worktreePath: "/wt",
    startedAt: "2026-11-23T08:00:00Z",
    updatedAt: "2026-11-23T08:00:00Z",
    resumeCount: 0,
    counters: { testFix: 0, review: 0, ci: 0 },
    tests: [],
    nits: [],
    proofs: [],
    flakyJobs: [],
    ...over,
  };
}

describe("nextTicket", () => {
  it("reprend d'abord un ticket en cours d'un projet configuré", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    await store.save(state({ key: "demo-1", iid: 1, phase: "blocked" }));
    await store.save(state({ key: "demo-2", iid: 2, phase: "finalized" }));
    await store.save(state({ key: "other-3", iid: 3, projectName: "other" }));
    await store.save(state({ key: "demo-4", iid: 4, phase: "reviewed" }));
    gitlab.queue = [{ project: config.projects[0]!, iid: 9, title: "q", labeledAt: "2026-11-23T07:00:00Z" }];
    const next = await nextTicket({ config, gitlab, store });
    expect(next).toMatchObject({ iid: 4, source: "resume" });
    expect(gitlab.log.count("gitlab.listQueuedIssues")).toBe(0);
  });

  it("sinon prend le premier de la file GitLab", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    await store.save(state({ phase: "blocked" }));
    gitlab.queue = [
      { project: config.projects[0]!, iid: 9, title: "q", labeledAt: "1" },
      { project: config.projects[0]!, iid: 10, title: "r", labeledAt: "2" },
    ];
    expect(await nextTicket({ config, gitlab, store })).toMatchObject({ iid: 9, source: "queue" });
    gitlab.queue = [];
    expect(await nextTicket({ config, gitlab, store })).toBeNull();
  });
});

describe("nextTicket : commandes /saver", () => {
  it("un ticket en pause n'est pas repris ; une demande de reprise rend repris même un ticket bloqué ou livré", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    await store.save(state({ key: "demo-1", iid: 1, phase: "analysed", pause: { reason: "plan" } }));
    expect(await nextTicket({ config, gitlab, store })).toBeNull();

    await store.save(state({ key: "demo-2", iid: 2, phase: "blocked", resumeRequest: { kind: "retry" } }));
    expect(await nextTicket({ config, gitlab, store })).toMatchObject({ iid: 2, source: "resume" });

    const delivered = new MemoryStore();
    await delivered.save(state({ key: "demo-3", iid: 3, phase: "finalized", resumeRequest: { kind: "fix" } }));
    expect(await nextTicket({ config, gitlab, store: delivered })).toMatchObject({ iid: 3, source: "resume" });
    await delivered.save(state({ key: "demo-3", iid: 3, phase: "finalized" }));
    expect(await nextTicket({ config, gitlab, store: delivered })).toBeNull();
  });

  it("/saver next : un ticket de la file passe avant une reprise ; sans priorité, l'ordre habituel", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const commandStore = new MemoryCommandStore();
    await store.save(state({ key: "demo-1", iid: 1, phase: "implemented" }));
    gitlab.queue = [
      { project: config.projects[0]!, iid: 8, title: "a", labeledAt: "1" },
      { project: config.projects[0]!, iid: 9, title: "b", labeledAt: "2" },
    ];
    expect(await nextTicket({ config, gitlab, store, commandStore })).toMatchObject({ iid: 1, source: "resume" });
    await commandStore.save("demo-9", { priority: 200 });
    await commandStore.save("demo-8", { priority: 300 });
    expect(await nextTicket({ config, gitlab, store, commandStore })).toMatchObject({ iid: 9, source: "queue" });
    expect(await nextTicket({ config, gitlab, store, commandStore }, { exclude: new Set(["demo-9"]) })).toMatchObject({ iid: 8 });
  });
});

describe("runWatch", () => {
  it("purge les runs, traite les tickets, survit aux erreurs de polling et s'arrête sur signal", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    const processed: number[] = [];
    const purged: number[] = [];
    let polls = 0;
    gitlab.listQueuedIssues = async () => {
      polls += 1;
      if (polls === 1) throw new Error("GitLab 502");
      if (polls === 2) return [{ project: config.projects[0]!, iid: 5, title: "x", labeledAt: "1" }];
      return [];
    };
    const sleeps: number[] = [];
    await runWatch(
      {
        config,
        gitlab,
        store,
        purgeOldRuns: async (d) => {
          purged.push(d);
        },
        processor: {
          async process(_p: ProjectConfig, iid: number, opts) {
            processed.push(iid);
            expect(opts?.signal).toBe(ctrl.signal);
            return state({ iid, phase: "finalized" });
          },
        },
        sleep: async (ms) => {
          sleeps.push(ms);
          if (sleeps.length === 3) ctrl.abort();
        },
      },
      { signal: ctrl.signal },
    );
    expect(purged).toEqual([30]);
    expect(processed).toEqual([5]);
    expect(polls).toBe(3);
    expect(sleeps).toEqual([120_000, 120_000, 120_000]);
  });

  it("met de côté un ticket qui échoue 3 fois de suite hors traitement et passe au suivant", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    const immediate = new AbortController();
    gitlab.queue = [
      { project: config.projects[0]!, iid: 5, title: "cassé", labeledAt: "1" },
      { project: config.projects[0]!, iid: 6, title: "ok", labeledAt: "2" },
    ];
    const processed: number[] = [];
    let sleeps = 0;
    await runWatch(
      {
        config,
        gitlab,
        store,
        processor: {
          async process(_p: ProjectConfig, iid: number, opts) {
            processed.push(iid);
            expect(opts?.abortNow?.aborted).toBe(false);
            if (iid === 5) throw new Error("getIssue 500");
            gitlab.queue = gitlab.queue.filter((q) => q.iid !== 6);
            return state({ iid, phase: "finalized" });
          },
        },
        sleep: async () => {
          sleeps += 1;
          if (sleeps === 5) ctrl.abort();
        },
      },
      { signal: ctrl.signal, immediateSignal: immediate.signal },
    );
    // 3 échecs (avec attente entre les deux premiers), mise de côté, puis le suivant sans attendre ;
    // ensuite le ticket mis de côté n'est plus repris.
    expect(processed).toEqual([5, 5, 5, 6]);
  });

  it("mise à l'écart limitée à 30 min, compteur d'échecs remis à zéro à l'expiration", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    gitlab.queue = [{ project: config.projects[0]!, iid: 5, title: "cassé", labeledAt: "1" }];
    const processedAt: number[] = [];
    let clock = 0;
    let sleeps = 0;
    await runWatch(
      {
        config,
        gitlab,
        store,
        now: () => clock,
        processor: {
          async process() {
            processedAt.push(clock / 60_000);
            throw new Error("getIssue 500");
          },
        },
        sleep: async () => {
          sleeps += 1;
          clock += 60_000; // une minute par cycle
          if (sleeps === 34) ctrl.abort();
        },
      },
      { signal: ctrl.signal },
    );
    // 3 échecs (0, 1, 2 min) → mis de côté jusqu'à 32 min ; repris ensuite avec un compteur à zéro :
    // deux nouveaux échecs ne suffisent pas à le remettre de côté.
    expect(processedAt).toEqual([0, 1, 2, 32, 33]);
  });

  it("nextTicket ignore les tickets exclus, en reprise comme en file", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    await store.save(state({ key: "demo-4", iid: 4, phase: "reviewed" }));
    gitlab.queue = [
      { project: config.projects[0]!, iid: 9, title: "q", labeledAt: "1" },
      { project: config.projects[0]!, iid: 10, title: "r", labeledAt: "2" },
    ];
    expect(await nextTicket({ config, gitlab, store }, { exclude: new Set(["demo-4", "demo-9"]) })).toMatchObject({
      iid: 10,
      source: "queue",
    });
  });

  it("ne purge pas si les transcripts sont désactivés et sort tout de suite si déjà arrêté", async () => {
    const config = makeConfig({ transcripts: { enabled: false, retentionDays: 30 } }, makeProject());
    const ctrl = new AbortController();
    ctrl.abort();
    let purged = false;
    await runWatch(
      {
        config,
        gitlab: new FakeGitLab(new CallLog()),
        store: new MemoryStore(),
        purgeOldRuns: async () => {
          purged = true;
        },
        processor: {
          process: async () => {
            throw new Error("ne doit pas être appelé");
          },
        },
      },
      { signal: ctrl.signal },
    );
    expect(purged).toBe(false);
  });
});

describe("runWatch : commandes /saver", () => {
  function fakeCommands(onPoll: (n: number) => number = () => 0) {
    const events: string[] = [];
    let polls = 0;
    const controls = new Map<string, RunControl>();
    const service: CommandService = {
      async poll() {
        events.push("poll");
        polls += 1;
        return onPoll(polls);
      },
      registerRun(key, control) {
        events.push(`register:${key}`);
        controls.set(key, control);
        return () => {
          events.push(`unregister:${key}`);
          controls.delete(key);
        };
      },
      async afterProcess(key) {
        events.push(`after:${key}`);
      },
    };
    return { service, events, controls };
  }

  it("lit les commandes à chaque cycle, avant de choisir le ticket, et signale la fin de traitement", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    gitlab.queue = [{ project: config.projects[0]!, iid: 5, title: "x", labeledAt: "1" }];
    const cmd = fakeCommands();
    const order: string[] = [];
    await runWatch(
      {
        config,
        gitlab,
        store,
        commands: cmd.service,
        startInterval: () => () => undefined,
        processor: {
          async process(_p: ProjectConfig, iid: number) {
            order.push(`process:${iid}`);
            gitlab.queue = [];
            return state({ iid, phase: "finalized" });
          },
        },
        sleep: async () => ctrl.abort(),
      },
      { signal: ctrl.signal },
    );
    expect(cmd.events).toEqual(["poll", "register:demo-5", "unregister:demo-5", "after:demo-5"]);
    expect(order).toEqual(["process:5"]);
  });

  it("stop et abort d'un ticket interrompent ce ticket seul, sans arrêter la boucle", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    gitlab.queue = [{ project: config.projects[0]!, iid: 5, title: "x", labeledAt: "1" }];
    const cmd = fakeCommands();
    const seen: { stop: boolean; now: boolean }[] = [];
    await runWatch(
      {
        config,
        gitlab,
        store,
        commands: cmd.service,
        startInterval: () => () => undefined,
        processor: {
          async process(_p: ProjectConfig, iid: number, opts) {
            const before = { stop: opts?.signal?.aborted === true, now: opts?.abortNow?.aborted === true };
            cmd.controls.get("demo-5")!.stop();
            const afterStop = { stop: opts?.signal?.aborted === true, now: opts?.abortNow?.aborted === true };
            cmd.controls.get("demo-5")!.abort();
            seen.push(before, afterStop, { stop: opts?.signal?.aborted === true, now: opts?.abortNow?.aborted === true });
            gitlab.queue = [];
            return state({ iid, phase: "implemented" });
          },
        },
        sleep: async () => ctrl.abort(),
      },
      { signal: ctrl.signal },
    );
    expect(seen).toEqual([
      { stop: false, now: false },
      { stop: true, now: false },
      { stop: true, now: true },
    ]);
    expect(ctrl.signal.aborted).toBe(true); // c'est le test qui l'a abandonné, pas la commande
  });

  it("lit les commandes en arrière-plan pendant un traitement", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    gitlab.queue = [{ project: config.projects[0]!, iid: 5, title: "x", labeledAt: "1" }];
    const cmd = fakeCommands();
    const ticks: (() => void)[] = [];
    let stopped = 0;
    await runWatch(
      {
        config,
        gitlab,
        store,
        commands: cmd.service,
        startInterval: (fn, ms) => {
          expect(ms).toBe(config.commands.livePollSec * 1000);
          ticks.push(fn);
          return () => {
            stopped += 1;
          };
        },
        processor: {
          async process(_p: ProjectConfig, iid: number) {
            ticks[0]!(); // une échéance du poller pendant le traitement
            await new Promise((r) => setTimeout(r, 0));
            gitlab.queue = [];
            return state({ iid, phase: "finalized" });
          },
        },
        sleep: async () => ctrl.abort(),
      },
      { signal: ctrl.signal },
    );
    expect(cmd.events.filter((e) => e === "poll")).toHaveLength(2); // début de cycle + arrière-plan
    expect(stopped).toBe(ticks.length); // chaque poller de fond est arrêté
  });

  it("une commande lue pendant l'attente réveille la boucle sans attendre le délai de polling", async () => {
    const config = makeConfig();
    const gitlab = new FakeGitLab(new CallLog());
    const store = new MemoryStore();
    const ctrl = new AbortController();
    const cmd = fakeCommands(() => 1);
    let woken = false;
    await runWatch(
      {
        config,
        gitlab,
        store,
        commands: cmd.service,
        startInterval: (fn) => {
          queueMicrotask(fn);
          return () => undefined;
        },
        processor: {
          async process() {
            throw new Error("rien à traiter");
          },
        },
        sleep: async (_ms, signal) => {
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          woken = signal.aborted && !ctrl.signal.aborted;
          ctrl.abort();
        },
      },
      { signal: ctrl.signal },
    );
    expect(woken).toBe(true);
  });

  it("commandes désactivées : aucune lecture", async () => {
    const config = makeConfig({ commands: { enabled: false, allowedUsers: [], livePollSec: 30 } });
    const gitlab = new FakeGitLab(new CallLog());
    const ctrl = new AbortController();
    const cmd = fakeCommands();
    await runWatch(
      {
        config,
        gitlab,
        store: new MemoryStore(),
        commands: cmd.service,
        processor: {
          async process() {
            throw new Error("rien");
          },
        },
        sleep: async () => ctrl.abort(),
      },
      { signal: ctrl.signal },
    );
    expect(cmd.events).toEqual([]);
  });
});
