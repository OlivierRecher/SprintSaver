import { describe, expect, it } from "vitest";
import type { TicketState } from "../../src/contracts.js";
import { newTicketState } from "../../src/state/store.js";
import { ActionError } from "../../src/ui/actions.js";
import { createActionsStatus, createDashboard } from "../../src/ui/dashboard.js";
import { createQueueSource } from "../../src/ui/queue-source.js";
import { CallLog, FakeGitLab, MemoryCommandStore, MemoryRecorder, MemoryStore, makeConfig } from "../helpers/fakes.js";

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
    updatedAt: "2026-12-15T09:00:00Z",
    ...over,
  });
}

function setup(enabled = true) {
  const config = makeConfig();
  const log = new CallLog();
  const gitlab = new FakeGitLab(log);
  const store = new MemoryStore();
  const commandStore = new MemoryCommandStore();
  const dashboard = createDashboard({
    config,
    store,
    recorder: new MemoryRecorder(),
    commandStore,
    gitlab,
    queue: createQueueSource({ config, gitlab, ttlMs: 60_000, now: () => NOW }),
    lock: () => null,
    session: async () => null,
    retro: async () => null,
    actionsStatus: async () => (enabled ? { enabled: true, username: "me" } : { enabled: false, reason: "compte non écouté" }),
    token: "t",
    now: () => NOW,
  });
  return { dashboard, gitlab, store, commandStore, log };
}

describe("createDashboard.act", () => {
  it("poste la commande sur le ticket, puis la montre en attente jusqu'à sa lecture par watch", async () => {
    const { dashboard, gitlab, store, commandStore } = setup();
    await store.save(state(3, { phase: "blocked", phaseBeforeBlock: "tests_green", analysis: undefined }));

    const done = await dashboard.act({ key: "demo-3", action: "retry", text: "Garde l'API." });
    expect(done).toEqual({ label: "Relancer" });
    const posted = [...gitlab.statusNotes];
    expect(posted).toHaveLength(1);
    const [noteId, body] = posted[0] ?? [0, ""];
    expect(body).toBe("/saver retry\nGarde l'API.");

    const before = (await dashboard.snapshot()).attention[0];
    expect(before?.pending).toEqual([{ label: "Relancer", at: NOW.toISOString(), read: false }]);
    // Tant que watch ne l'a pas lue, aucune autre action : rien ne part en double.
    expect(before?.actions).toEqual([]);
    await expect(dashboard.act({ key: "demo-3", action: "retry" })).rejects.toThrow("attend déjà la lecture de watch");

    await commandStore.save("demo-3", { cursor: noteId });
    const after = (await dashboard.snapshot()).attention[0];
    expect(after?.pending[0]?.read).toBe(true);
    expect(after?.actions.length).toBeGreaterThan(0);
  });

  it("refuse une action que le moteur n'accepterait pas, sans rien poster", async () => {
    const { dashboard, store, log } = setup();
    await store.save(state(3, { phase: "blocked", phaseBeforeBlock: "analysed" }));
    await expect(dashboard.act({ key: "demo-3", action: "skip-ci" })).rejects.toBeInstanceOf(ActionError);
    await expect(dashboard.act({ key: "demo-9", action: "retry" })).rejects.toThrow("n'est plus affiché");
    expect(log.count("gitlab.postNote")).toBe(0);
  });

  it("actions coupées : refus avec la raison", async () => {
    const { dashboard, store, log } = setup(false);
    await store.save(state(3, { phase: "blocked" }));
    await expect(dashboard.act({ key: "demo-3", action: "retry" })).rejects.toThrow("compte non écouté");
    expect(log.count("gitlab.postNote")).toBe(0);
  });

  it("page d'un ticket : null s'il est inconnu ou si la clé est invalide", async () => {
    const { dashboard, store } = setup();
    await store.save(state(3, { phase: "finalized" }));
    expect(await dashboard.ticket("demo-3")).toContain("Ticket 3");
    expect(await dashboard.ticket("demo-4")).toBeNull();
  });
});

describe("createActionsStatus", () => {
  it("le compte glab doit être écouté par watch", async () => {
    const gitlab = new FakeGitLab(new CallLog());
    expect(await createActionsStatus({ config: makeConfig(), gitlab })()).toEqual({ enabled: true, username: "me" });

    const other = makeConfig({ gitlab: { url: "https://gitlab.com", username: "camille", userId: 1 } });
    expect(await createActionsStatus({ config: other, gitlab })()).toMatchObject({
      enabled: false,
      reason: expect.stringContaining("allowedUsers"),
    });

    const listed = makeConfig({
      gitlab: { url: "https://gitlab.com", username: "camille", userId: 1 },
      commands: { enabled: true, allowedUsers: ["me"], livePollSec: 30 },
    });
    expect((await createActionsStatus({ config: listed, gitlab })()).enabled).toBe(true);
  });

  it("commandes coupées dans la config, ou compte illisible : désactivées", async () => {
    const gitlab = new FakeGitLab(new CallLog());
    const off = makeConfig({ commands: { enabled: false, allowedUsers: [], livePollSec: 30 } });
    expect((await createActionsStatus({ config: off, gitlab })()).enabled).toBe(false);

    gitlab.currentUser = async () => {
      throw new Error("401 Unauthorized");
    };
    const status = await createActionsStatus({ config: makeConfig(), gitlab })();
    expect(status).toMatchObject({ enabled: false, reason: expect.stringContaining("401 Unauthorized") });
  });

  it("un échec est revérifié au bout d'une minute, un succès est retenu", async () => {
    let t = 0;
    let calls = 0;
    let fail = true;
    const gitlab = new FakeGitLab(new CallLog());
    gitlab.currentUser = async () => {
      calls++;
      if (fail) throw new Error("réseau");
      return { id: 42, username: "me", name: "Me" };
    };
    const status = createActionsStatus({ config: makeConfig(), gitlab, now: () => new Date(t) });
    expect((await status()).enabled).toBe(false);
    fail = false;
    t = 30_000;
    expect((await status()).enabled).toBe(false);
    t = 61_000;
    expect((await status()).enabled).toBe(true);
    t = 999_000;
    await status();
    expect(calls).toBe(2);
  });
});
