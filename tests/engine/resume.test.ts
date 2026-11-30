import { describe, expect, it } from "vitest";
import type { AnalysisResult, TicketState } from "../../src/contracts.js";
import { canSkipReview, inCiStage, reachedPhase, retryTarget } from "../../src/engine/resume.js";

const analysis = { type: "feature" } as AnalysisResult;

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
    analysis,
    ...over,
  };
}

describe("reachedPhase", () => {
  it("phase avant blocage pour un ticket bloqué", () => {
    expect(reachedPhase(state({ phase: "blocked", phaseBeforeBlock: "tests_green" }))).toBe("tests_green");
    expect(reachedPhase(state({ phase: "blocked" }))).toBe("picked");
    expect(reachedPhase(state({ phase: "pushed" }))).toBe("pushed");
  });
});

describe("retryTarget", () => {
  it("analyse : depuis la préparation si elle est faite, sinon depuis le début", () => {
    expect(retryTarget("analyse", state({ phase: "implemented" }))).toEqual({ ok: true, phase: "prepared" });
    expect(retryTarget("analyse", state({ phase: "blocked", phaseBeforeBlock: "picked", analysis: undefined }))).toEqual({
      ok: true,
      phase: "picked",
    });
  });

  it("tests et code exigent une analyse ; code exige aussi les tests écrits", () => {
    expect(retryTarget("tests", state({}))).toEqual({ ok: true, phase: "analysed" });
    expect(retryTarget("tests", state({ analysis: undefined }))).toMatchObject({
      ok: false,
      reason: expect.stringContaining("retry analyse"),
    });
    expect(retryTarget("code", state({ phase: "implemented" }))).toEqual({ ok: true, phase: "tests_written" });
    expect(retryTarget("code", state({ phase: "analysed" }))).toMatchObject({ ok: false });
  });

  it("review exige des tests verts ; ci exige la fin de la review", () => {
    expect(retryTarget("review", state({ phase: "implemented" }))).toMatchObject({ ok: false });
    expect(retryTarget("review", state({ phase: "tests_green" }))).toEqual({ ok: true, phase: "tests_green" });
    expect(retryTarget("ci", state({ phase: "tests_green" }))).toMatchObject({ ok: false });
    expect(retryTarget("ci", state({ phase: "blocked", phaseBeforeBlock: "pushed", mrIid: 5 }))).toEqual({ ok: true, phase: "pushed" });
    expect(retryTarget("ci", state({ phase: "reviewed" }))).toEqual({ ok: true, phase: "reviewed" });
  });
});

describe("canSkipReview et inCiStage", () => {
  it("skip review entre les tests verts et la livraison", () => {
    expect(canSkipReview(state({ phase: "blocked", phaseBeforeBlock: "tests_green" }))).toBe(true);
    expect(canSkipReview(state({ phase: "pushed" }))).toBe(true);
    expect(canSkipReview(state({ phase: "implemented" }))).toBe(false);
    expect(canSkipReview(state({ phase: "finalized" }))).toBe(false);
    expect(canSkipReview(state({ phase: "blocked", phaseBeforeBlock: "tests_green", analysis: undefined }))).toBe(false);
  });

  it("skip ci : arrêté à la CI ou bloqué par elle", () => {
    expect(inCiStage(state({ phase: "pushed" }))).toBe(true);
    expect(inCiStage(state({ phase: "blocked", blockedByCi: true }))).toBe(true);
    expect(inCiStage(state({ phase: "blocked" }))).toBe(false);
    expect(inCiStage(state({ phase: "reviewed" }))).toBe(false);
  });
});
