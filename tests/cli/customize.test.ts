import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentSkillPath, claudeSkillsDir, renderEffortLevels } from "../../src/cli/customize.js";
import type { ProjectConfig } from "../../src/config/schema.js";
import { makeConfig } from "../helpers/fakes.js";

describe("skill pour l'agent de l'utilisateur", () => {
  it("le skill livré existe et cite chaque levier de personnalisation", () => {
    expect(existsSync(agentSkillPath())).toBe(true);
    const text = readFileSync(agentSkillPath(), "utf8");
    expect(text).toMatch(/^---\nname: sprintsaver\n/);
    for (const word of [
      "config default",
      "config check",
      "skills eject",
      "skills apply",
      "plugin new",
      "checks:",
      "reviewers:",
      "events:",
    ]) {
      expect(text).toContain(word);
    }
  });

  it("s'installe dans les skills personnels de Claude Code, CLAUDE_CONFIG_DIR compris", () => {
    expect(claudeSkillsDir({ CLAUDE_CONFIG_DIR: "/cfg" })).toBe("/cfg/skills");
    expect(claudeSkillsDir({})).toMatch(/\.claude\/skills$/);
  });

  it("le skill décrit les niveaux d'effort", () => {
    const text = readFileSync(agentSkillPath(), "utf8");
    for (const word of ["effort.levels", "config effort", "/saver effort", "--effort"]) expect(text).toContain(word);
  });
});

describe("config effort (ADR, amendement 13)", () => {
  const project = { name: "boutique", effort: "high" } as ProjectConfig;

  it("tableau des trois niveaux : sessions, étapes, plafonds", () => {
    const text = renderEffortLevels(makeConfig({ projects: [project] }), project);
    expect(text).toContain("Niveau par défaut : medium (effort.default)");
    expect(text).toContain("Projet boutique : high");
    expect(text).toContain("Tickets de boutique : high");
    // Phases rangées par rôle, chaque groupe avec la raison de ses choix.
    expect(text).toMatch(/^ {2}Jugement : sessions courtes .*\n {4}analyse +claude-opus-5-5 · medium +claude-opus-5-5 · xhigh/m);
    expect(text).toMatch(/^ {4}implement +claude-sonnet-5-5 · high +claude-opus-5-5 · high +claude-opus-5-5 · xhigh$/m);
    expect(text).toMatch(/^ {4}test-fix +claude-sonnet-5-5 · medium +claude-sonnet-5-5 · high +claude-opus-5-5 · medium$/m);
    expect(text).toMatch(/^ {2}sessions de review +1 +1 +2$/m);
    expect(text).toMatch(/^ {2}rétro +non +oui +oui$/m);
    expect(text).toMatch(/^ {2}durée +90 min +180 min +300 min$/m);
    expect(text).not.toContain("surchargé");
  });

  it("surcharges marquées, interrupteurs globaux signalés", () => {
    const config = makeConfig({
      effort: { default: "low", levels: { low: { phases: { implement: { model: "claude-opus-5-5" } }, limits: { testFix: 4 } } } },
      screenshots: { enabled: false },
    });
    const text = renderEffortLevels(config);
    expect(text).toContain("Niveau par défaut : low");
    expect(text).toMatch(/^ {4}implement +claude-opus-5-5 · high \* +claude-opus-5-5 · high +claude-opus-5-5 · xhigh$/m);
    expect(text).toMatch(/^ {2}test\/fix +4 \* +5 +8$/m);
    expect(text).toContain("* : surchargé dans effort.levels.");
    expect(text).toContain("screenshots.enabled: false coupe les captures à tous les niveaux.");
  });
});
