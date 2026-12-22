import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Extensions, TicketEvent } from "../../src/contracts.js";
import { isolatedDeps, isolatedForge } from "../../src/engine/isolated.js";
import { createTicketProcessor } from "../../src/engine/processor.js";
import {
  CallLog,
  FakeAgent,
  FakeGit,
  FakeGitLab,
  MemoryCommandStore,
  MemoryRecorder,
  MemoryStore,
  makeConfig,
  makeProject,
} from "../helpers/fakes.js";

const KEY = "demo-12";
const TICKET_WRITES = [
  "gitlab.addLabel",
  "gitlab.removeLabel",
  "gitlab.setStatus",
  "gitlab.updateIssueDescription",
  "gitlab.comment",
  "gitlab.postNote",
  "gitlab.updateNote",
];
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sprintsaver-isolated-"));
  process.env.SPRINTSAVER_HOME = home;
});
afterEach(() => {
  delete process.env.SPRINTSAVER_HOME;
  rmSync(home, { recursive: true, force: true });
});

function harness() {
  const log = new CallLog();
  const gitlab = new FakeGitLab(log);
  const agent = new FakeAgent(log, gitlab);
  const store = new MemoryStore();
  const commandStore = new MemoryCommandStore();
  const events: TicketEvent[] = [];
  const extensions: Extensions = { checks: () => [], reviewers: () => [], emit: async (e) => void events.push(e) };
  const reports: string[] = [];
  const project = makeProject();
  const processor = createTicketProcessor(
    isolatedDeps(
      {
        config: makeConfig({ retro: { enabled: false } }, project),
        gitlab,
        git: new FakeGit(log),
        agent,
        store,
        recorder: new MemoryRecorder(),
        commandStore,
        extensions,
        userHome: join(home, "user"),
      },
      (m) => reports.push(m),
    ),
  );
  return {
    log,
    gitlab,
    agent,
    store,
    commandStore,
    events,
    reports,
    run: () => processor.process(project, 12, { manual: true, isolated: true }),
  };
}

describe("run --isolated (ADR, amendement 15)", () => {
  it("livre la MR Ready sans aucune écriture sur le ticket", async () => {
    const h = harness();
    const state = await h.run();

    expect(state.phase).toBe("finalized");
    expect(state.isolated).toBe(true);
    expect(h.log.count("gitlab.createDraftMr")).toBe(1);
    expect(h.log.count("gitlab.markMrReady")).toBe(1);
    for (const write of TICKET_WRITES) expect(h.log.count(write), `${write} ne doit jamais partir`).toBe(0);
    expect(h.gitlab.comments).toEqual([]);
  });

  it("la MR pointe vers le ticket sans le fermer au merge", async () => {
    const h = harness();
    const state = await h.run();
    const descriptions = h.gitlab.mrUpdates.flatMap((u) => (u.patch.description ? [u.patch.description] : []));
    expect(descriptions.length).toBeGreaterThan(0);
    for (const d of descriptions) {
      expect(d).not.toContain("Closes #12");
      expect(d).toContain(`Ticket : ${state.webUrl}`);
    }
  });

  it("les commentaires retenus sont rapportés, questions bloquantes comprises", async () => {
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
    expect(h.gitlab.comments).toEqual([]);
    expect(h.log.count("gitlab.setStatus")).toBe(0);
    expect(h.reports.some((r) => r.includes("Quel arrondi ?"))).toBe(true);
    expect(h.reports).toContain("#12 : statut « blocked » non posé");
  });

  it("aucun événement de plugin : leurs commandes peuvent écrire hors de la MR", async () => {
    const h = harness();
    await h.run();
    expect(h.events).toEqual([]);
  });

  it("les options /saver en attente restent pour watch : une pause plan attendrait un go jamais lu", async () => {
    const h = harness();
    await h.commandStore.save(KEY, { pending: { plan: true } });
    const state = await h.run();
    expect(state.options?.plan).toBeUndefined();
    expect((await h.commandStore.load(KEY)).pending).toEqual({ plan: true });
  });
});

describe("isolatedForge", () => {
  it("retient chaque écriture sur le ticket ou les discussions et laisse passer lectures et MR", async () => {
    const log = new CallLog();
    const gitlab = new FakeGitLab(log);
    const reports: string[] = [];
    const forge = isolatedForge(gitlab, (m) => reports.push(m));
    const project = makeProject();

    await forge.addLabel(1, 12, "auto::ready");
    await forge.removeLabel(1, 12, "auto::ready");
    await forge.setStatus(project, 12, "inProgress");
    await forge.updateIssueDescription(1, 12, "- [x] fait");
    await forge.comment(1, 12, "bonjour");
    await forge.updateNote(1, 12, await forge.postNote(1, 12, "statut"), "statut 2");
    await forge.reactToNote({ kind: "issue", projectId: 1, iid: 12 }, 3, "eyes");
    await forge.commentMr(1, 5, "retouche");
    await forge.replyToMrThread(1, 5, "t1", "réponse");
    await forge.resolveMrThread(1, 5, "t1");
    await forge.deleteBranch(1, "sprintsaver/12-x");

    expect(log.entries).toEqual([]);
    expect(gitlab.reactions).toEqual([]);
    expect(reports).toContain("#12 : commentaire non posté :\nbonjour");

    await forge.getIssue(1, 12);
    await forge.markMrReady(1, 5);
    expect(log.entries).toEqual(["gitlab.getIssue", "gitlab.markMrReady"]);
  });
});
