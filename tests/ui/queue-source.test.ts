import { describe, expect, it } from "vitest";
import { createQueueSource, issueUrl } from "../../src/ui/queue-source.js";
import { CallLog, FakeGitLab, makeConfig, makeProject } from "../helpers/fakes.js";

describe("createQueueSource", () => {
  it("lit la file en arrière-plan, puis la garde jusqu'à péremption", async () => {
    let t = 0;
    const log = new CallLog();
    const gitlab = new FakeGitLab(log);
    gitlab.queue = [{ project: makeProject(), iid: 5, title: "Export", labeledAt: "2026-12-15T07:00:00Z" }];
    const source = createQueueSource({ config: makeConfig(), gitlab, ttlMs: 1000, now: () => new Date(t) });

    expect(source.get()).toEqual({ status: "loading" });
    await source.refresh();
    expect(source.get()).toMatchObject({
      status: "ok",
      items: [{ project: "demo", iid: 5, title: "Export", webUrl: "https://gitlab.com/team/demo/-/issues/5" }],
    });
    const calls = () => log.count("gitlab.listQueuedIssues");
    expect(calls()).toBe(1);
    t = 500;
    source.get();
    expect(calls()).toBe(1);
    t = 1500;
    source.get();
    await source.refresh();
    expect(calls()).toBe(2);
  });

  it("une erreur garde la dernière file connue et dit pourquoi", async () => {
    const gitlab = new FakeGitLab(new CallLog());
    gitlab.queue = [{ project: makeProject(), iid: 5, title: "Export", labeledAt: "x" }];
    const source = createQueueSource({ config: makeConfig(), gitlab, ttlMs: 0 });
    await source.refresh();
    gitlab.queueError = new Error("réseau coupé");
    await source.refresh();
    expect(source.get()).toMatchObject({ status: "error", message: "réseau coupé", items: [{ iid: 5 }] });
  });

  it("sans connexion GitLab : erreur explicite, aucun appel", () => {
    const source = createQueueSource({ config: makeConfig(), gitlab: null, ttlMs: 0 });
    expect(source.get()).toMatchObject({ status: "error", message: "connexion GitLab indisponible" });
  });

  it("issueUrl : sans double barre oblique", () => {
    expect(issueUrl("https://gitlab.example.com/", "g/p", 3)).toBe("https://gitlab.example.com/g/p/-/issues/3");
  });
});
