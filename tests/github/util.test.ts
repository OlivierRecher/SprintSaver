import { describe, expect, it } from "vitest";
import {
  aggregateRunStatus,
  cleanActionsLog,
  dedupeRuns,
  htmlImageSources,
  imageFileName,
  isPullRequestEvent,
  markdownImageUrls,
  isInstanceImageHost,
  reactionFor,
  stripGitHubDraftPrefix,
  type RawRun,
} from "../../src/github/util.js";

const run = (id: number, extra: Partial<RawRun> = {}): RawRun => ({
  id,
  name: "CI",
  workflow_id: 1,
  head_sha: "abc",
  event: "push",
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/acme/app/actions/runs/${id}`,
  ...extra,
});

describe("dedupeRuns", () => {
  it("garde le run le plus récent par workflow et par événement, trié par id", () => {
    const runs = [
      run(5, { workflow_id: 1, event: "push" }),
      run(3, { workflow_id: 1, event: "push" }),
      run(4, { workflow_id: 1, event: "pull_request" }),
      run(2, { workflow_id: 2, event: "push" }),
      run(7, { workflow_id: 1, event: "push" }),
    ];
    expect(dedupeRuns(runs).map((r) => r.id)).toEqual([2, 4, 7]);
  });

  it("liste vide : liste vide", () => {
    expect(dedupeRuns([])).toEqual([]);
  });
});

describe("aggregateRunStatus", () => {
  const done = (conclusion: string | null) => run(1, { status: "completed", conclusion });

  it("aucun run : pending ; un run actif : running s'il y en a un en cours, sinon pending", () => {
    expect(aggregateRunStatus([])).toBe("pending");
    expect(aggregateRunStatus([done("success"), run(2, { status: "in_progress", conclusion: null })])).toBe("running");
    expect(aggregateRunStatus([done("failure"), run(2, { status: "queued", conclusion: null })])).toBe("pending");
    expect(aggregateRunStatus([run(2, { status: "requested", conclusion: null })])).toBe("pending");
  });

  it("tous terminés : un échec l'emporte sur une annulation, une annulation sur un succès", () => {
    expect(aggregateRunStatus([done("success"), done("failure"), done("cancelled")])).toBe("failed");
    expect(aggregateRunStatus([done("timed_out")])).toBe("failed");
    expect(aggregateRunStatus([done("startup_failure")])).toBe("failed");
    expect(aggregateRunStatus([done("success"), done("cancelled")])).toBe("canceled");
  });

  it("approbation d'environnement ou action requise : manual (fin sans échec)", () => {
    expect(aggregateRunStatus([done("success"), run(2, { status: "waiting", conclusion: null })])).toBe("manual");
    expect(aggregateRunStatus([done("action_required")])).toBe("manual");
    expect(aggregateRunStatus([done("stale")])).toBe("manual");
  });

  it("tous sautés : skipped ; succès, neutral et sautés mêlés : success", () => {
    expect(aggregateRunStatus([done("skipped"), done("skipped")])).toBe("skipped");
    expect(aggregateRunStatus([done("success"), done("neutral"), done("skipped")])).toBe("success");
  });
});

describe("cleanActionsLog", () => {
  it("retire BOM, horodatages, marqueurs de groupe et séquences ANSI ; garde le type des annotations", () => {
    const raw = [
      "\uFEFF2026-12-01T10:00:00.1234567Z ##[group]Run npm test",
      "2026-12-01T10:00:01.0000000Z \u001b[31mFAIL\u001b[0m tests/a.test.ts",
      "2026-12-01T10:00:02Z ##[endgroup]",
      "2026-12-01T10:00:03.5Z ##[error]Process completed with exit code 1.",
      "2026-12-01T10:00:04.5Z ##[warning]Node 16 is deprecated",
      "2026-12-01T10:00:05.5Z line with 2026-12-01T10:00:05Z inside",
    ].join("\n");
    expect(cleanActionsLog(raw)).toBe(
      [
        "Run npm test",
        "FAIL tests/a.test.ts",
        "",
        "error: Process completed with exit code 1.",
        "warning: Node 16 is deprecated",
        "line with 2026-12-01T10:00:05Z inside",
      ].join("\n"),
    );
  });
});

describe("isInstanceImageHost : le jeton ne part qu'aux hôtes de l'instance", () => {
  it("github.com : github.com, ses sous-domaines et githubusercontent.com", () => {
    for (const h of ["github.com", "api.github.com", "private-user-images.githubusercontent.com"]) {
      expect(isInstanceImageHost("https://github.com", h)).toBe(true);
    }
    for (const h of ["acme.ghe.com", "evil.com", "github.com.evil.com", "notgithub.com"]) {
      expect(isInstanceImageHost("https://github.com", h)).toBe(false);
    }
  });
  it("GHES et ghe.com : l'instance et ses sous-domaines, jamais github.com ni un autre locataire", () => {
    expect(isInstanceImageHost("https://ghe.example.com", "ghe.example.com")).toBe(true);
    expect(isInstanceImageHost("https://ghe.example.com", "media.ghe.example.com")).toBe(true);
    expect(isInstanceImageHost("https://ghe.example.com", "github.com")).toBe(false);
    expect(isInstanceImageHost("https://ghe.example.com", "user-images.githubusercontent.com")).toBe(false);
    expect(isInstanceImageHost("https://acme.ghe.com", "acme.ghe.com")).toBe(true);
    expect(isInstanceImageHost("https://acme.ghe.com", "other.ghe.com")).toBe(false);
  });
});

describe("reactionFor", () => {
  it("ramène les emojis du moteur aux huit réactions GitHub", () => {
    expect(reactionFor("white_check_mark")).toBe("+1");
    expect(reactionFor("heavy_check_mark")).toBe("+1");
    expect(reactionFor("thumbsup")).toBe("+1");
    expect(reactionFor("x")).toBe("confused");
    expect(reactionFor("warning")).toBe("confused");
    expect(reactionFor("no_entry")).toBe("-1");
    expect(reactionFor("thumbsdown")).toBe("-1");
    expect(reactionFor("tada")).toBe("hooray");
    for (const same of ["rocket", "heart", "eyes", "laugh"]) expect(reactionFor(same)).toBe(same);
  });

  it("tout autre emoji : eyes", () => {
    expect(reactionFor("hourglass")).toBe("eyes");
    expect(reactionFor("")).toBe("eyes");
  });
});

describe("stripGitHubDraftPrefix", () => {
  it("retire les préfixes de brouillon, même répétés ou en casse libre", () => {
    expect(stripGitHubDraftPrefix("Draft: Ajoute l'export")).toBe("Ajoute l'export");
    expect(stripGitHubDraftPrefix("[Draft] [WIP] Ajoute l'export")).toBe("Ajoute l'export");
    expect(stripGitHubDraftPrefix("  draft:wip: Ajoute")).toBe("Ajoute");
    expect(stripGitHubDraftPrefix("(Draft) Ajoute")).toBe("Ajoute");
  });

  it("laisse un titre sans préfixe ou qui contient « draft » ailleurs", () => {
    expect(stripGitHubDraftPrefix("Ajoute le mode draft")).toBe("Ajoute le mode draft");
    expect(stripGitHubDraftPrefix("Drafting: plan")).toBe("Drafting: plan");
  });
});

describe("images", () => {
  it("htmlImageSources : src absolues décodées, dédoublonnées ; relatives et data-canonical-src ignorées", () => {
    const html = [
      '<p><a href="x"><img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=eyJ&amp;v=1" alt="a"></a></p>',
      "<img alt='b' src='https://github.com/user-attachments/assets/b1'>",
      '<img data-canonical-src="https://example.com/c.png" src="https://camo.githubusercontent.com/c">',
      '<img src="/relative.png"><img src="https://github.com/user-attachments/assets/b1">',
    ].join("");
    expect(htmlImageSources(html)).toEqual([
      "https://private-user-images.githubusercontent.com/1/a.png?jwt=eyJ&v=1",
      "https://github.com/user-attachments/assets/b1",
      "https://camo.githubusercontent.com/c",
    ]);
  });

  it("markdownImageUrls : images markdown (avec titre ou chevrons) et balises img, URL absolues seulement", () => {
    const md = [
      "![capture](https://github.com/user-attachments/assets/1)",
      "![t](<https://example.com/b.png>)",
      '![t2](https://example.com/c.png "titre")',
      "![rel](./local.png)",
      '<img width="300" src="https://github.com/user-attachments/assets/2">',
      "[lien](https://example.com/pas-une-image.png)",
      "![capture](https://github.com/user-attachments/assets/1)",
    ].join("\n");
    expect(markdownImageUrls(md)).toEqual([
      "https://github.com/user-attachments/assets/1",
      "https://example.com/b.png",
      "https://example.com/c.png",
      "https://github.com/user-attachments/assets/2",
    ]);
  });

  it("imageFileName : empreinte de l'URL, nom lisible assaini, extension tirée du type", () => {
    const a = imageFileName("https://github.com/user-attachments/assets/abc-123", "image/png");
    expect(a).toMatch(/^[0-9a-f]{8}-abc-123\.png$/);
    expect(imageFileName("https://github.com/user-attachments/assets/abc-123", "image/png")).toBe(a);
    expect(imageFileName("https://github.com/user-attachments/assets/abc-124", "image/png")).not.toBe(a);
    expect(imageFileName("https://x.example/dir/mon%20image.JPEG?jwt=1", "image/jpeg; charset=binary")).toMatch(
      /^[0-9a-f]{8}-mon_image\.JPEG$/,
    );
    expect(imageFileName("https://x.example/shot.png", "image/png")).toMatch(/-shot\.png$/);
    expect(imageFileName("https://x.example/..hidden", null)).toMatch(/^[0-9a-f]{8}-hidden$/);
    expect(imageFileName("https://x.example/", "image/webp")).toMatch(/^[0-9a-f]{8}-image\.webp$/);
    expect(imageFileName(`https://x.example/${"a".repeat(300)}`, "image/gif")).toHaveLength(120);
  });
});

describe("isPullRequestEvent", () => {
  it("événements de PR seulement", () => {
    for (const e of ["pull_request", "pull_request_target", "pull_request_review", "pull_request_review_comment"]) {
      expect(isPullRequestEvent(e)).toBe(true);
    }
    for (const e of ["push", "workflow_dispatch", "schedule", "merge_group"]) expect(isPullRequestEvent(e)).toBe(false);
  });
});
