import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPlugins } from "../../src/plugins/registry.js";
import { manifestTemplate } from "../../src/plugins/manifest.js";

let root: string;
let pluginsDir: string;
const toolSkillsDir = "/outil/skills";
let userSkillsDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sprintsaver-plugins-"));
  pluginsDir = join(root, "plugins");
  userSkillsDir = join(root, "skills");
  mkdirSync(pluginsDir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function plugin(id: string, manifest: string, files: Record<string, string> = {}): string {
  const dir = join(pluginsDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sprintsaver-plugin.yaml"), manifest);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const load = () => loadPlugins({ pluginsDir, toolSkillsDir, userSkillsDir });

describe("loadPlugins", () => {
  it("sans dossier de plugins : rien, et seule la couche de l'outil", () => {
    rmSync(pluginsDir, { recursive: true });
    const set = load();
    expect(set.plugins).toEqual([]);
    expect(set.errors).toEqual([]);
    expect(set.skillLayers("demo")).toEqual([{ name: "", root: toolSkillsDir }]);
    expect(set.checks("demo")).toEqual([]);
  });

  it("lit checks, reviewers et events, filtrés par projet", () => {
    plugin(
      "acme.qualite",
      [
        "id: acme.qualite",
        "projects: [boutique]",
        "checks:",
        "  - name: lint",
        "    run: npm run lint",
        "reviewers:",
        "  - name: sécurité",
        "    skill: reviewers/securite.md",
        "events:",
        "  - on: ticket.delivered",
        "    run: ./notifier.sh",
      ].join("\n"),
      { "reviewers/securite.md": "---\nname: x\n---\nCherche les injections." },
    );
    const set = load();
    expect(set.errors).toEqual([]);
    expect(set.checks("boutique")).toEqual([{ plugin: "acme.qualite", name: "lint", run: "npm run lint" }]);
    expect(set.checks("autre")).toEqual([]);
    expect(set.reviewers("boutique")).toEqual([{ plugin: "acme.qualite", name: "sécurité", skill: "Cherche les injections." }]);
    expect(set.hooks("boutique", "ticket.delivered")).toEqual([
      { plugin: "acme.qualite", dir: expect.stringContaining("acme.qualite"), run: "./notifier.sh" },
    ]);
    expect(set.hooks("boutique", "ticket.blocked")).toEqual([]);
  });

  it("couches de skills : outil, plugins par ordre d'id, puis l'utilisateur", () => {
    plugin("zeta", "id: zeta", { "skills/phases/review/SKILL.md": "z" });
    plugin("alpha", "id: alpha", { "skills/phases/review/SKILL.md": "a" });
    plugin("sans-skills", "id: sans-skills");
    mkdirSync(userSkillsDir);
    expect(
      load()
        .skillLayers("demo")
        .map((l) => l.name),
    ).toEqual(["", "alpha", "zeta", "user"]);
  });

  it("le manifeste de `plugin new` est valide tel quel", () => {
    plugin("acme.neuf", manifestTemplate("acme.neuf"));
    const set = load();
    expect(set.errors).toEqual([]);
    expect(set.plugins[0]?.manifest.version).toBe("0.1.0");
  });

  it("plugins invalides écartés avec une erreur lisible, les autres restent", () => {
    plugin("ok", "id: ok");
    plugin("faute", "id: faute\nchekcs: []");
    plugin("mauvais-id", "id: autre");
    plugin("reserve", "id: user");
    plugin("skill-absent", "id: skill-absent\nreviewers:\n  - name: x\n    skill: ../hors.md");
    mkdirSync(join(pluginsDir, "vide"));
    symlinkSync(join(root, "disparu"), join(pluginsDir, "lien-casse"));
    const set = load();
    expect(set.plugins.map((p) => p.id)).toEqual(["ok"]);
    const byEntry = Object.fromEntries(set.errors.map((e) => [e.entry, e.message]));
    expect(byEntry.faute).toContain("chekcs");
    expect(byEntry["mauvais-id"]).toContain("nom du dossier");
    expect(byEntry.reserve).toContain("réservé");
    expect(byEntry["skill-absent"]).toContain("skill introuvable");
    expect(byEntry.vide).toContain("absent");
    expect(byEntry["lien-casse"]).toContain("n'existe plus");
  });

  it("un plugin lié (symlink) est lu depuis sa cible", () => {
    const target = join(root, "dev", "acme");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "sprintsaver-plugin.yaml"), "id: acme\nchecks:\n  - name: t\n    run: make t");
    symlinkSync(target, join(pluginsDir, "acme"));
    const set = load();
    expect(set.errors).toEqual([]);
    expect(set.plugins[0]?.dir).toContain(join("dev", "acme"));
  });
});
