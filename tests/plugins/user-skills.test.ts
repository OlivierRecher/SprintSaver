import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSkillContext } from "../../src/agent/skills.js";
import type { ProjectConfig } from "../../src/config/schema.js";
import { loadPlugins } from "../../src/plugins/registry.js";
import { applySkillPatch, ejectSkill, listSkillOverrides, normalizeSkillPath } from "../../src/plugins/user-skills.js";

let root: string;
let tool: string;
let user: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sprintsaver-userskills-"));
  tool = join(root, "outil");
  user = join(root, "home", "skills");
  mkdirSync(join(tool, "phases", "review"), { recursive: true });
  writeFileSync(join(tool, "phases", "review", "SKILL.md"), "---\nname: review\n---\n\nRelis le diff.\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const dirs = () => ({ toolSkillsDir: tool, userSkillsDir: user });
const set = () => loadPlugins({ pluginsDir: join(root, "plugins"), ...dirs() });

describe("normalizeSkillPath", () => {
  it("complète le chemin d'un skill et refuse ce qui sort de skills/", () => {
    expect(normalizeSkillPath("phases/review")).toBe("phases/review/SKILL.md");
    expect(normalizeSkillPath("skills/types/bug/")).toBe("types/bug/SKILL.md");
    expect(normalizeSkillPath("projects/_template.md")).toBe("projects/_template.md");
    expect(() => normalizeSkillPath("../../etc/passwd")).toThrow("invalide");
  });
});

describe("skills eject", () => {
  it("copie qui remplace l'original, et signalée quand l'original change", async () => {
    const target = await ejectSkill("phases/review", dirs());
    const copy = readFileSync(target, "utf8");
    expect(copy).toContain("mode: replace");
    expect(copy).toContain("name: review");
    expect(copy).toContain("Relis le diff.");
    const project = { name: "demo" } as ProjectConfig;
    writeFileSync(target, copy.replace("Relis le diff.", "Relis le diff, ligne à ligne."));
    const ctx = await buildSkillContext({
      phase: "review",
      ticketType: "bug",
      project,
      worktreePath: root,
      layers: set().skillLayers("demo"),
    });
    expect(ctx.text).toContain("ligne à ligne");
    expect(ctx.text.match(/Relis le diff/g)).toHaveLength(1);

    expect(listSkillOverrides(set(), dirs())).toEqual([{ layer: "user", rel: "phases/review/SKILL.md", mode: "replace", outdated: false }]);
    writeFileSync(join(tool, "phases", "review", "SKILL.md"), "Nouvelle méthode.");
    expect(listSkillOverrides(set(), dirs())[0]?.outdated).toBe(true);
    await expect(ejectSkill("phases/review", dirs())).rejects.toThrow("existe déjà");
    await expect(ejectSkill("phases/absente", dirs())).rejects.toThrow("introuvable");
  });
});

describe("skills apply", () => {
  it("applique un patch de rétro aux skills de l'utilisateur, refuse un patch inapplicable", async () => {
    const home = join(root, "home");
    const patch = join(root, "retro.patch");
    writeFileSync(
      patch,
      [
        "diff --git a/skills/projects/demo.md b/skills/projects/demo.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/skills/projects/demo.md",
        "@@ -0,0 +1,2 @@",
        "+# Projet demo",
        "+- `npm test` exige `docker compose up -d db`.",
        "",
      ].join("\n"),
    );
    await applySkillPatch(patch, home);
    expect(readFileSync(join(home, "skills", "projects", "demo.md"), "utf8")).toContain("docker compose");
    await expect(applySkillPatch(patch, home)).rejects.toThrow("inapplicable");
    await expect(applySkillPatch(join(root, "absent.patch"), home)).rejects.toThrow("introuvable");
  });

  it("chemin relatif lu depuis le dossier courant ; ~ versionné dans git n'empêche pas l'application", async () => {
    await execa("git", ["init", "-q", root]); // dotfiles : le dossier parent de ~/.sprintsaver est un dépôt
    const home = join(root, "home");
    const runDir = join(home, "runs", "demo-42");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "retro.patch"), demoPatch);
    const cwd = process.cwd();
    process.chdir(runDir);
    try {
      await applySkillPatch("retro.patch", home);
    } finally {
      process.chdir(cwd);
    }
    expect(readFileSync(join(home, "skills", "projects", "demo.md"), "utf8")).toContain("docker compose");
  });
});

describe("listSkillOverrides : lien cassé", () => {
  it("ignore un lien cassé au lieu d'échouer", () => {
    mkdirSync(join(user, "projects"), { recursive: true });
    symlinkSync(join(root, "absent.md"), join(user, "projects", "demo.md"));
    writeFileSync(join(user, "projects", "autre.md"), "# Autre\n");
    expect(listSkillOverrides(set(), dirs()).map((o) => o.rel)).toEqual(["projects/autre.md"]);
  });
});

const demoPatch = [
  "diff --git a/skills/projects/demo.md b/skills/projects/demo.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/skills/projects/demo.md",
  "@@ -0,0 +1,2 @@",
  "+# Projet demo",
  "+- `npm test` exige `docker compose up -d db`.",
  "",
].join("\n");
