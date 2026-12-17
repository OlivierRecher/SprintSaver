import { describe, expect, it } from "vitest";
import { blockedComment, deliveredComment } from "../../src/domain/comments.js";
import { helpText } from "../../src/domain/commands.js";
import { forgeTerms, GITHUB_TERMS, GITLAB_TERMS } from "../../src/domain/forge-terms.js";
import { inProgressBanner, IN_PROGRESS_BANNER } from "../../src/domain/mr-description.js";
import { statusNoteBody } from "../../src/domain/status-note.js";
import type { TicketState } from "../../src/contracts.js";

const limits = { testFix: 5, review: 3, ci: 3 };
const state = (over: Partial<TicketState>): TicketState => ({
  version: 1,
  key: "app-7",
  projectName: "app",
  projectId: 1,
  iid: 7,
  title: "t",
  webUrl: "https://github.com/acme/app/issues/7",
  phase: "finalized",
  branch: "sprintsaver/7-t",
  worktreePath: "/wt",
  startedAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  resumeCount: 0,
  counters: { testFix: 0, review: 0, ci: 0 },
  tests: [],
  nits: [],
  proofs: [],
  flakyJobs: [],
  ...over,
});

describe("vocabulaire de la forge (ADR, amendement 12)", () => {
  it("GitLab par défaut, PR sur GitHub", () => {
    expect(forgeTerms(undefined)).toBe(GITLAB_TERMS);
    expect(forgeTerms("gitlab").mr).toBe("MR");
    expect(forgeTerms("github")).toMatchObject({ forge: "GitHub", cli: "gh", mr: "PR", mrLong: "pull request", mrRef: "#" });
  });

  it("commentaires de livraison et de blocage", () => {
    const delivered = deliveredComment({
      mrUrl: "https://github.com/acme/app/pull/3",
      provenCount: 1,
      totalTestable: 1,
      untestable: [],
      terms: GITHUB_TERMS,
    });
    expect(delivered).toContain("**PR prête à relire**");
    expect(delivered).toContain("commentez la PR");
    expect(delivered).not.toMatch(/\bMR\b/);
    const blocked = blockedComment({ reason: "r", details: [], branch: "b", mrUrl: "https://x/pull/3", mentions: [], terms: GITHUB_TERMS });
    expect(blocked).toContain("[PR brouillon](https://x/pull/3)");
    expect(deliveredComment({ mrUrl: "u", provenCount: 0, totalTestable: 0, untestable: [] })).toContain("**MR prête à relire**");
  });

  it("commentaire de statut, aide des commandes et bannière de description", () => {
    const note = statusNoteBody({ state: state({ mrUrl: "https://x/pull/3" }), limits, terms: GITHUB_TERMS });
    expect(note).toContain("✅ PR prête à relire");
    expect(note).toContain("[PR](https://x/pull/3)");
    expect(helpText(GITHUB_TERMS)).toContain("sur une PR livrée");
    expect(helpText()).toContain("sur une MR livrée");
    expect(inProgressBanner(GITHUB_TERMS)).toContain("cette PR");
    expect(IN_PROGRESS_BANNER).toContain("cette MR");
  });
});
