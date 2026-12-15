import { describe, expect, it } from "vitest";
import type { TicketState } from "../../src/contracts.js";
import { newTicketState } from "../../src/state/store.js";
import { renderMain, renderPage, renderTicketPage } from "../../src/ui/render.js";
import { type Snapshot, type SnapshotDeps, buildSnapshot } from "../../src/ui/snapshot.js";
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

async function snapshot(states: TicketState[], over: Partial<SnapshotDeps> = {}): Promise<Snapshot> {
  const store = new MemoryStore();
  for (const s of states) await store.save(s);
  return buildSnapshot({
    config: makeConfig(),
    store,
    recorder: new MemoryRecorder(),
    commandStore: new MemoryCommandStore(),
    queue: () => ({ status: "ok", items: [], fetchedAt: NOW.toISOString() }),
    lock: () => ({ pid: 1, startedAt: "2026-12-15T07:00:00Z", command: "watch" }),
    session: async () => null,
    posted: () => [],
    actions: { enabled: true, username: "me" },
    now: () => NOW,
    ...over,
  });
}

describe("renderPage", () => {
  it("échappe les textes venus de GitLab et rend le code en ligne", async () => {
    const snap = await snapshot([
      state(1, {
        title: `<img src=x onerror="alert(1)">`,
        phase: "blocked",
        phaseBeforeBlock: "tests_green",
        blockedReason: "plafond atteint : `round()` <b>avant</b> la somme",
      }),
    ]);
    const html = renderPage(snap, { token: "t0k" });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("<code>round()</code> &lt;b&gt;avant&lt;/b&gt;");
  });

  it("respecte la CSP : ni style ni script en ligne, jeton de page présent", async () => {
    const html = renderPage(await snapshot([state(1, { phase: "analysed" })]), { token: "t0k" });
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(html).toContain('<meta name="sprintsaver-token" content="t0k">');
  });

  it("le titre de l'onglet compte ce qui requiert une action", async () => {
    const snap = await snapshot([state(1, { phase: "blocked" }), state(2, { phase: "analysed", pause: { reason: "plan" } })]);
    expect(renderPage(snap, { token: "t" })).toContain("<title>(2) SprintSaver · suivi</title>");
    expect(renderMain(snap)).toContain('data-page-title="(2) SprintSaver · suivi"');
  });

  it("les boutons portent l'action et la commande, recalculées par le serveur à l'envoi", async () => {
    const html = renderMain(await snapshot([state(1, { phase: "analysed", pause: { reason: "plan" } })]));
    expect(html).toContain('data-act="go"');
    expect(html).toContain('data-key="demo-1"');
    expect(html).toContain('data-command="/saver go"');
    expect(html).toContain("Valider le plan");
  });

  it("watch arrêté et actions coupées : la page le dit, sans boutons", async () => {
    const snap = await snapshot([state(1, { phase: "blocked" })], {
      lock: () => null,
      actions: { enabled: false, reason: "compte non écouté" },
    });
    const html = renderMain(snap);
    expect(html).toContain("watch est arrêté.");
    expect(html).toContain("Actions désactivées.</b> compte non écouté");
    expect(html).not.toContain("data-act=");
  });

  it("états vides explicites", async () => {
    const html = renderMain(await snapshot([]));
    expect(html).toContain("Aucun ticket en cours.");
    expect(html).toContain("Rien à débloquer.");
    expect(html).toContain("Backlog vide.");
    expect(html).toContain("Aucune MR livrée pour l'instant.");
  });

  it("vocabulaire d'équipe : étapes et blocage", async () => {
    const html = renderMain(await snapshot([state(1, { phase: "blocked", phaseBeforeBlock: "tests_green" })]));
    expect(html).toContain("Bloqué en code review");
    expect(html).not.toContain('data-act="fix"');
  });
});

describe("renderTicketPage", () => {
  it("liste les sessions et les critères, avec leur preuve", async () => {
    const s = state(5, {
      phase: "finalized",
      mrIid: 9,
      mrUrl: "https://gitlab.example.com/mr/9",
      analysis: {
        type: "feature",
        typeSource: "labels",
        summary: "",
        plan: ["Ajouter l'export"],
        criteria: [
          { index: 0, text: "le total est `arrondi`", checkedInitially: false, testable: true },
          { index: 1, text: "validé par le PO", checkedInitially: false, testable: false, reason: "validation humaine" },
          { index: 2, text: "export en CSV", checkedInitially: false, noteId: 4, noteAuthor: "lea", testable: true },
        ],
        precedents: [],
        assumptions: [],
        blockingQuestions: [],
      },
      proofs: [{ index: 0, proven: true, tests: ["total arrondi"], reason: "" }],
    });
    const snap = await snapshot([s]);
    const html = renderTicketPage(
      snap,
      {
        state: s,
        summaries: [
          {
            ticketKey: "demo-5",
            phase: "review",
            iteration: 2,
            startedAt: "2026-12-15T08:30:00Z",
            durationMs: 300_000,
            outcome: "ok",
            costUsd: 1.2,
            facts: ["0 finding"],
          },
        ],
        retro: "Aucune leçon.",
      },
      { token: "t" },
    );
    expect(html).toContain("<b>code review</b> n° 2");
    expect(html).toContain("1,20 $");
    expect(html).toContain("le total est <code>arrondi</code>");
    expect(html).toMatch(/is-proven[\s\S]*prouvé/);
    expect(html).toContain("validation humaine");
    expect(html).toContain("commentaire de @lea");
    expect(html).toContain("Aucune leçon.");
    expect(html).not.toContain('data-live="1"');
  });
});
