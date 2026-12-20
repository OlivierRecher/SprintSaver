import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { AGENT_PHASES, OPUS, SONNET } from "../../src/config/agent-phases.js";
import {
  BUILTIN_EFFORT_LEVELS,
  effortLevelSettings,
  effortProfile,
  migrateLegacyEffort,
  PHASE_GROUPS,
  SESSION_EFFORTS,
  sessionSettings,
  TICKET_EFFORTS,
  ticketEffort,
} from "../../src/config/effort.js";
import { ConfigSchema, migrateLegacyConfig } from "../../src/config/schema.js";

const forge = { username: "o", userId: 5 };
const parse = (extra: object = {}) => ConfigSchema.parse({ forge, ...extra });

describe("niveaux de l'outil (ADR, amendement 13)", () => {
  const group = (label: string) => PHASE_GROUPS.find((g) => g.label === label)!.phases;
  const at = (level: (typeof TICKET_EFFORTS)[number]) => BUILTIN_EFFORT_LEVELS[level].phases;

  it("chaque phase est rangée dans un seul groupe", () => {
    const grouped = PHASE_GROUPS.flatMap((g) => g.phases);
    expect([...grouped].sort()).toEqual([...AGENT_PHASES].sort());
  });

  it("jugement : Opus à tous les niveaux, xhigh dès medium", () => {
    for (const phase of group("Jugement")) {
      for (const level of TICKET_EFFORTS) expect(at(level)[phase].model).toBe(OPUS);
      expect(at("medium")[phase].effort).toBe("xhigh");
      expect(at("high")[phase].effort).toBe("xhigh");
    }
  });

  it("code : Sonnet en low, Opus au-dessus, les tests un cran sous le code", () => {
    for (const phase of group("Code")) {
      expect(at("low")[phase].model).toBe(SONNET);
      expect(at("medium")[phase].model).toBe(OPUS);
      expect(at("high")[phase].model).toBe(OPUS);
    }
    expect(TICKET_EFFORTS.map((l) => at(l)["write-tests"])).toEqual([
      { model: SONNET, effort: "medium" },
      { model: OPUS, effort: "medium" },
      { model: OPUS, effort: "high" },
    ]);
    expect(TICKET_EFFORTS.map((l) => at(l).implement.effort)).toEqual(["high", "high", "xhigh"]);
  });

  it("corrections : Sonnet en low ; tests rouges et findings sur Sonnet jusqu'à medium, CI et conflits sur Opus dès medium", () => {
    for (const phase of group("Corrections")) expect(at("low")[phase]).toEqual({ model: SONNET, effort: "medium" });
    for (const phase of ["test-fix", "review-fix"] as const) {
      expect(at("medium")[phase]).toEqual({ model: SONNET, effort: "high" });
      expect(at("high")[phase]).toEqual({ model: OPUS, effort: "medium" });
    }
    for (const phase of ["ci-fix", "rebase-fix"] as const) {
      expect(at("medium")[phase]).toEqual({ model: OPUS, effort: "medium" });
      expect(at("high")[phase]).toEqual({ model: OPUS, effort: "high" });
    }
  });

  it("rédaction et outils : Sonnet partout", () => {
    for (const phase of group("Rédaction et outils")) for (const level of TICKET_EFFORTS) expect(at(level)[phase].model).toBe(SONNET);
  });

  it("aucune phase ne baisse en passant au niveau supérieur (modèle, puis effort)", () => {
    const rank = (p: { model: string; effort: string }) => (p.model === OPUS ? 10 : 0) + SESSION_EFFORTS.indexOf(p.effort as never);
    for (const phase of AGENT_PHASES) {
      expect(rank(at("low")[phase])).toBeLessThanOrEqual(rank(at("medium")[phase]));
      expect(rank(at("medium")[phase])).toBeLessThanOrEqual(rank(at("high")[phase]));
    }
  });

  it("les niveaux montent : plus de review, de plafonds et de tours de low à high", () => {
    const [low, medium, high] = TICKET_EFFORTS.map((l) => BUILTIN_EFFORT_LEVELS[l]);
    for (const key of ["testFix", "review", "ci", "maxDurationMin", "maxTurnsPerSession"] as const) {
      expect(low!.limits[key]).toBeLessThan(medium!.limits[key]);
      expect(medium!.limits[key]).toBeLessThan(high!.limits[key]);
    }
    expect(low!.steps.reviewSessions).toBeLessThanOrEqual(medium!.steps.reviewSessions);
    expect(medium!.steps.reviewSessions).toBeLessThan(high!.steps.reviewSessions);
    expect(low!.steps).toMatchObject({ pluginReviewers: false, screenshots: false, chrome: false, retro: false, precedentCheck: false });
    expect(medium!.steps.precedentCheck).toBe(true);
    expect(high!.steps.precedentCheck).toBe(true);
  });
});

describe("config effort", () => {
  it("par défaut : niveau medium, aucune surcharge", () => {
    const config = parse();
    expect(config.effort).toEqual({ default: "medium", levels: {} });
    expect(effortLevelSettings(config, "high")).toEqual(BUILTIN_EFFORT_LEVELS.high);
  });

  it("une surcharge ne remplace que ses clés", () => {
    const config = parse({
      effort: {
        levels: {
          low: { phases: { implement: { model: OPUS } }, steps: { retro: true }, limits: { testFix: 4 } },
        },
      },
    });
    const low = effortLevelSettings(config, "low");
    expect(low.phases.implement).toEqual({ model: OPUS, effort: "high" });
    expect(low.phases.analyse).toEqual(BUILTIN_EFFORT_LEVELS.low.phases.analyse);
    expect(low.steps).toEqual({ ...BUILTIN_EFFORT_LEVELS.low.steps, retro: true });
    expect(low.limits).toEqual({ ...BUILTIN_EFFORT_LEVELS.low.limits, testFix: 4 });
    expect(effortLevelSettings(config, "medium")).toEqual(BUILTIN_EFFORT_LEVELS.medium);
  });

  it("valeurs invalides refusées", () => {
    const bad = (effort: object) => ConfigSchema.safeParse({ forge, effort }).success;
    expect(bad({ default: "max" })).toBe(false);
    expect(bad({ levels: { extreme: {} } })).toBe(false);
    expect(bad({ levels: { low: { phases: { inconnue: { model: OPUS } } } } })).toBe(false);
    expect(bad({ levels: { low: { phases: { review: { effort: "énorme" } } } } })).toBe(false);
    expect(bad({ levels: { low: { steps: { reviewSessions: 0 } } } })).toBe(false);
    expect(bad({ levels: { low: { limits: { testFix: 0 } } } })).toBe(false);
    expect(bad({ levels: { high: { phases: { review: { effort: "max" } } } } })).toBe(true);
    const project = {
      name: "p",
      id: 1,
      path: "g/p",
      httpUrl: "https://g/p.git",
      status: { mode: "labels", inProgress: "a", inReview: "b", blocked: "c" },
    };
    expect(ConfigSchema.safeParse({ forge, projects: [{ ...project, effort: "high" }] }).success).toBe(true);
    expect(ConfigSchema.safeParse({ forge, projects: [{ ...project, effort: "xhigh" }] }).success).toBe(false);
  });
});

describe("niveau d'un ticket et réglages de ses sessions", () => {
  it("option du ticket, puis projet, puis config", () => {
    const config = parse({ effort: { default: "high" } });
    expect(ticketEffort(config, {})).toBe("high");
    expect(ticketEffort(config, { effort: "low" })).toBe("low");
    expect(ticketEffort(config, { effort: "low" }, { effort: "medium" })).toBe("medium");
    expect(effortProfile(config, { effort: "low" }).level).toBe("low");
  });

  it("Chrome : phases de chrome.phases, si le niveau, la config et le ticket le permettent", () => {
    const config = parse();
    const medium = effortLevelSettings(config, "medium");
    expect(sessionSettings(config, medium, "review").chrome).toBe(true);
    expect(sessionSettings(config, medium, "implement").chrome).toBe(false);
    expect(sessionSettings(config, effortLevelSettings(config, "low"), "review").chrome).toBe(false);
    expect(sessionSettings(parse({ chrome: { enabled: false } }), medium, "review").chrome).toBe(false);
    expect(sessionSettings(config, medium, "review", { noChrome: true }).chrome).toBe(false);
  });

  it("modèle, effort et tours du niveau ; opus force Opus sans toucher à l'effort", () => {
    const config = parse();
    const low = effortLevelSettings(config, "low");
    expect(sessionSettings(config, low, "mr-writeup")).toEqual({ model: SONNET, effort: "low", chrome: false, maxTurns: 100 });
    expect(sessionSettings(config, low, "mr-writeup", { opus: true })).toMatchObject({ model: OPUS, effort: "low" });
  });
});

describe("migration des anciennes clés models et limits", () => {
  it("modèles des phases et plafonds différents des défauts : surcharges du niveau medium", () => {
    const migrated = migrateLegacyConfig({
      forge,
      models: { review: "claude-fable-5-2", "mr-writeup": SONNET, init: "claude-haiku-5-5" },
      limits: { testFix: 8, review: 3, ci: 3, maxDurationMin: 180, maxTurnsPerSession: 150, commandTimeoutMin: 30, ciTimeoutMin: 60 },
    });
    expect(migrated).toEqual({
      forge,
      models: { init: "claude-haiku-5-5" },
      limits: { commandTimeoutMin: 30, ciTimeoutMin: 60 },
      effort: { levels: { medium: { phases: { review: { model: "claude-fable-5-2" } }, limits: { testFix: 8 } } } },
    });
    const config = ConfigSchema.parse(migrated);
    const medium = effortLevelSettings(config, "medium");
    expect(medium.phases.review.model).toBe("claude-fable-5-2");
    expect(medium.limits.testFix).toBe(8);
    expect(effortLevelSettings(config, "high")).toEqual(BUILTIN_EFFORT_LEVELS.high);
  });

  it("une config écrite par init (valeurs par défaut recopiées) se charge sans surcharge", () => {
    const written = YAML.parse(
      [
        "forge: { username: o, userId: 5 }",
        "limits: { testFix: 5, review: 3, ci: 3, maxDurationMin: 180, maxTurnsPerSession: 150, commandTimeoutMin: 20, ciTimeoutMin: 60 }",
        "models: {}",
      ].join("\n"),
    );
    const config = ConfigSchema.parse(migrateLegacyConfig(written));
    expect(config.effort).toEqual({ default: "medium", levels: {} });
    expect(config.limits).toEqual({ commandTimeoutMin: 20, ciTimeoutMin: 60 });
    // La sauvegarde suivante n'écrit plus les anciennes clés.
    expect(YAML.stringify(config)).not.toMatch(/testFix|maxTurnsPerSession/);
  });

  it("une surcharge déjà présente dans effort.levels.medium l'emporte ; rien à migrer : objet inchangé", () => {
    const migrated = migrateLegacyEffort({
      models: { review: "ancien" },
      effort: { default: "low", levels: { medium: { phases: { review: { model: "nouveau" } } } } },
    });
    expect(migrated).toEqual({ models: {}, effort: { default: "low", levels: { medium: { phases: { review: { model: "nouveau" } } } } } });
    const current = { forge, effort: { default: "high" }, models: { init: "x" } };
    expect(migrateLegacyEffort(current)).toBe(current);
  });
});
