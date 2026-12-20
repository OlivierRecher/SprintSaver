import { describe, expect, it } from "vitest";
import type { TicketState } from "../../src/contracts.js";
import { SIGNATURE } from "../../src/domain/comments.js";
import { statusNoteBody } from "../../src/domain/status-note.js";

const limits = { testFix: 5, review: 3, ci: 3 };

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
    branch: "sprintsaver/1-t",
    worktreePath: "/wt",
    startedAt: "2026-11-23T08:00:00Z",
    updatedAt: "2026-11-23T08:00:00Z",
    resumeCount: 0,
    counters: { testFix: 1, review: 0, ci: 0 },
    tests: [],
    nits: [],
    proofs: [],
    flakyJobs: [],
    activeMs: 12 * 60_000,
    ...over,
  };
}

describe("statusNoteBody", () => {
  it("phase en cours : étapes faites cochées, étape courante sablier, compteurs et signature", () => {
    const body = statusNoteBody({ state: state({}), running: "tests_green", limits });
    expect(body).toContain("**SprintSaver** · ⏳ en cours");
    expect(body).toContain("✅ Analyse · ✅ Tests · ⏳ Code · ▫️ Review · ▫️ CI · ▫️ Livraison");
    expect(body).toContain("12 min · test/fix 1/5 · review 0/3 · CI 0/3");
    expect(body).toContain("`/saver stop`");
    expect(body.endsWith(`${SIGNATURE}\n`)).toBe(true);
  });

  it("niveau d'effort du ticket, entre le temps et les compteurs", () => {
    const body = statusNoteBody({ state: state({}), limits: { testFix: 8, review: 5, ci: 4 }, effort: "high" });
    expect(body).toContain("12 min · effort high · test/fix 1/8 · review 0/5 · CI 0/4");
  });

  it("bloqué : l'étape bloquée est marquée, la reprise est proposée", () => {
    const body = statusNoteBody({ state: state({ phase: "blocked", phaseBeforeBlock: "tests_green", mrUrl: "https://x/mr/1" }), limits });
    expect(body).toContain("⛔ bloqué");
    expect(body).toContain("⛔ Review");
    expect(body).toContain("[MR](https://x/mr/1)");
    expect(body).toContain("`/saver retry`");
  });

  it("plan à valider : `go` proposé", () => {
    const body = statusNoteBody({ state: state({ phase: "analysed", pause: { reason: "plan" } }), limits });
    expect(body).toContain("⏸ plan à valider");
    expect(body).toContain("`/saver go`");
  });

  it("livré : MR prête, `fix` proposé ; retouche en cours : mention dédiée", () => {
    expect(statusNoteBody({ state: state({ phase: "finalized" }), limits })).toContain("✅ MR prête à relire");
    expect(statusNoteBody({ state: state({ phase: "finalized" }), limits })).toContain("`/saver fix`");
    expect(statusNoteBody({ state: state({ phase: "finalized", rework: {} }), rework: true, limits })).toContain(
      "retouches de la MR en cours",
    );
  });
});
