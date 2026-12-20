import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { effortLevelSettings, sessionSettings } from "../../src/config/effort.js";
import { ConfigSchema, migrateLegacyConfig, ProjectConfigSchema, type AgentPhase } from "../../src/config/schema.js";

const status = { mode: "labels", inProgress: "a", inReview: "b", blocked: "c" };
const project = (id: number, extra: object = {}) => ({
  name: `p${id}`,
  id,
  path: `grp/p${id}`,
  httpUrl: `https://gitlab.example.com/grp/p${id}.git`,
  status,
  ...extra,
});

describe("aucun jeton dans la config (ADR, amendement 2)", () => {
  it("une config sans jeton est valide : la connexion est celle de glab", () => {
    const config = ConfigSchema.parse({ forge: { username: "olivier", userId: 5 }, projects: [project(1)] });
    expect(config.forge).toEqual({ kind: "gitlab", url: "https://gitlab.com", username: "olivier", userId: 5 });
  });

  it("une ancienne config avec des jetons en clair se charge, et les jetons ne sont plus réécrits", () => {
    const config = ConfigSchema.parse(
      migrateLegacyConfig({
        gitlab: { token: "glpat-old-global", username: "olivier", userId: 5 },
        projects: [project(1, { token: "glpat-old-project" })],
      }),
    );
    const saved = YAML.stringify(config);
    expect(saved).not.toContain("glpat-old");
    expect(saved).not.toMatch(/\btoken\b/);
  });
});

describe("forge (ADR, amendement 12)", () => {
  it("ancienne section gitlab : migrée en forge de type gitlab, sans jeton", () => {
    const migrated = migrateLegacyConfig({
      gitlab: { url: "https://gitlab.example.com", token: "x", username: "o", userId: 5 },
      triggerLabel: "go",
    });
    expect(migrated).toEqual({
      triggerLabel: "go",
      forge: { kind: "gitlab", url: "https://gitlab.example.com", username: "o", userId: 5 },
    });
    expect(ConfigSchema.parse(migrated).forge.url).toBe("https://gitlab.example.com");
  });

  it("une config déjà au nouveau format, ou illisible, n'est pas touchée", () => {
    const current = { forge: { kind: "github", username: "o", userId: 5 } };
    expect(migrateLegacyConfig(current)).toBe(current);
    expect(migrateLegacyConfig(null)).toBeNull();
    expect(migrateLegacyConfig([1])).toEqual([1]);
  });

  it("adresse par défaut selon la forge", () => {
    expect(ConfigSchema.parse({ forge: { kind: "github", username: "o", userId: 5 } }).forge.url).toBe("https://github.com");
    expect(ConfigSchema.parse({ forge: { username: "o", userId: 5 } }).forge).toMatchObject({ kind: "gitlab", url: "https://gitlab.com" });
    expect(ConfigSchema.safeParse({ forge: { kind: "bitbucket", username: "o", userId: 5 } }).success).toBe(false);
  });
});

describe("statuts : une cible par rôle", () => {
  const base = { name: "app", id: 1, path: "g/app", httpUrl: "https://gitlab.example.com/g/app.git" };

  it("ancien format « labels » converti en cibles label", () => {
    const p = ProjectConfigSchema.parse({ ...base, status: { mode: "labels", inProgress: "a", inReview: "b", blocked: "c" } });
    expect(p.status).toEqual({
      inProgress: { kind: "label", name: "a" },
      inReview: { kind: "label", name: "b" },
      blocked: { kind: "label", name: "c" },
    });
  });

  it("ancien format « native » converti en cibles natives", () => {
    const p = ProjectConfigSchema.parse({
      ...base,
      status: {
        mode: "native",
        inProgress: { id: "g1", name: "In progress" },
        inReview: { id: "g2", name: "R" },
        blocked: { id: "g3", name: "B" },
      },
    });
    expect(p.status.inProgress).toEqual({ kind: "native", id: "g1", name: "In progress" });
  });

  it("format mixte : natif pour en cours, labels pour les autres", () => {
    const status = {
      inProgress: { kind: "native", id: "g1", name: "In progress" },
      inReview: { kind: "label", name: "sprintsaver::en-review" },
      blocked: { kind: "label", name: "sprintsaver::bloque" },
    };
    expect(ProjectConfigSchema.parse({ ...base, status }).status).toEqual(status);
    expect(ProjectConfigSchema.safeParse({ ...base, status: { ...status, blocked: { kind: "label", name: "" } } }).success).toBe(false);
  });
});

describe("captures avant/après (ADR, amendement 3)", () => {
  it("activées par défaut, désactivables ; phase ui-captures sur Sonnet", async () => {
    const { SONNET } = await import("../../src/config/schema.js");
    const config = ConfigSchema.parse({ forge: { username: "o", userId: 5 } });
    expect(config.screenshots).toEqual({ enabled: true });
    expect(ConfigSchema.parse({ forge: { username: "o", userId: 5 }, screenshots: { enabled: false } }).screenshots.enabled).toBe(false);
    expect(effortLevelSettings(config, "medium").phases["ui-captures"].model).toBe(SONNET);
  });
});

describe("Claude in Chrome (ADR, amendement 4)", () => {
  it("activé par défaut pour ui-captures et review, réglable", async () => {
    const chromeFor = (c: ReturnType<typeof ConfigSchema.parse>, phase: AgentPhase) =>
      sessionSettings(c, effortLevelSettings(c, "medium"), phase).chrome;
    const config = ConfigSchema.parse({ forge: { username: "o", userId: 5 } });
    expect(config.chrome).toEqual({ enabled: true, phases: ["ui-captures", "review"] });
    expect(chromeFor(config, "review")).toBe(true);
    expect(chromeFor(config, "ui-captures")).toBe(true);
    expect(chromeFor(config, "implement")).toBe(false);
    const off = ConfigSchema.parse({ forge: { username: "o", userId: 5 }, chrome: { enabled: false } });
    expect(chromeFor(off, "review")).toBe(false);
    const only = ConfigSchema.parse({ forge: { username: "o", userId: 5 }, chrome: { phases: ["ui-captures"] } });
    expect(only.chrome.enabled).toBe(true);
    expect(chromeFor(only, "review")).toBe(false);
    expect(ConfigSchema.safeParse({ forge: { username: "o", userId: 5 }, chrome: { phases: ["inconnue"] } }).success).toBe(false);
  });
});

describe("toolchain relevée par init (ADR, amendement 5)", () => {
  it("optionnelle ; source vide par défaut ; pinnedBy optionnel", () => {
    const base = {
      name: "p",
      id: 1,
      path: "g/p",
      httpUrl: "https://g/p.git",
      status: { mode: "labels", inProgress: "a", inReview: "b", blocked: "c" },
    };
    expect(ProjectConfigSchema.parse(base).toolchain).toBeUndefined();
    const p = ProjectConfigSchema.parse({
      ...base,
      toolchain: [
        { tool: "node", required: "20.x" },
        { tool: "java", required: "17", source: "pom.xml", pinnedBy: "JAVA_HOME" },
      ],
    });
    expect(p.toolchain).toEqual([
      { tool: "node", required: "20.x", source: "" },
      { tool: "java", required: "17", source: "pom.xml", pinnedBy: "JAVA_HOME" },
    ]);
  });
});

describe("commandes /saver (ADR, amendement 8)", () => {
  it("activées par défaut, sans autre utilisateur autorisé que l'utilisateur de l'outil", () => {
    const config = ConfigSchema.parse({ forge: { username: "o", userId: 5 } });
    expect(config.commands).toEqual({ enabled: true, allowedUsers: [], livePollSec: 30 });
    const custom = ConfigSchema.parse({ forge: { username: "o", userId: 5 }, commands: { allowedUsers: ["alice"] } });
    expect(custom.commands).toEqual({ enabled: true, allowedUsers: ["alice"], livePollSec: 30 });
    expect(ConfigSchema.safeParse({ forge: { username: "o", userId: 5 }, commands: { livePollSec: 0 } }).success).toBe(false);
  });

  it("la phase rework tourne sur Opus", async () => {
    const { OPUS } = await import("../../src/config/schema.js");
    expect(effortLevelSettings(ConfigSchema.parse({ forge: { username: "o", userId: 5 } }), "medium").phases.rework.model).toBe(OPUS);
  });
});
