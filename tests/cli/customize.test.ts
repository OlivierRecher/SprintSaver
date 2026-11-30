import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentSkillPath, claudeSkillsDir } from "../../src/cli/customize.js";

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
});
