import { describe, expect, it } from "vitest";
import { SIGNATURE } from "../../src/domain/comments.js";
import { helpText, optionOf, parseBudget, parseCommands, type Command } from "../../src/domain/commands.js";

const commands = (body: string): Command[] => parseCommands(body).flatMap((p) => (p.ok ? [p.command] : []));

describe("parseCommands", () => {
  it("lit une commande en début de ligne, sans tenir compte de la casse", () => {
    expect(commands("/saver stop")).toEqual([{ name: "stop" }]);
    expect(commands("  /SAVER Status")).toEqual([{ name: "status" }]);
    expect(commands("/saver")).toEqual([{ name: "help" }]);
  });

  it("ignore le texte autour, le code, les citations et le milieu de phrase", () => {
    const body = [
      "Salut, voici le point.",
      "Tape `/saver retry` pour relancer.",
      "Une phrase /saver stop au milieu.",
      "> /saver abort",
      "```",
      "/saver restart confirm",
      "```",
      "~~~sh",
      "/saver go",
      "~~~",
      "/saver status",
    ].join("\n");
    expect(commands(body)).toEqual([{ name: "status" }]);
  });

  it("plusieurs commandes dans un commentaire, dans l'ordre", () => {
    expect(commands("/saver opus\n/saver budget 3h\n/saver plan")).toEqual([
      { name: "opus" },
      { name: "budget", minutes: 180 },
      { name: "plan" },
    ]);
  });

  it("effort : niveau low, medium ou high (alias français), sinon erreur", () => {
    expect(commands("/saver effort high\n/saver effort LOW\n/saver effort moyen")).toEqual([
      { name: "effort", level: "high" },
      { name: "effort", level: "low" },
      { name: "effort", level: "medium" },
    ]);
    expect(parseCommands("/saver effort max")[0]).toMatchObject({ ok: false, error: "`effort` attend `low`, `medium` ou `high`" });
    expect(parseCommands("/saver effort")[0]).toMatchObject({ ok: false });
  });

  it("un commentaire de l'outil (signature) ne contient jamais de commande", () => {
    expect(parseCommands(`/saver stop\n\n${SIGNATURE}`)).toEqual([]);
  });

  it("retry : phase facultative, consigne libre sur une ou plusieurs lignes", () => {
    expect(commands("/saver retry")).toEqual([{ name: "retry", from: undefined, guidance: undefined }]);
    expect(commands("/saver retry arrondis à l'entier")).toEqual([{ name: "retry", guidance: "arrondis à l'entier" }]);
    expect(commands("/saver retry review")).toEqual([{ name: "retry", from: "review", guidance: undefined }]);
    expect(commands("/saver retry tests sans mock\npuis une deuxième ligne\n\nautre paragraphe")).toEqual([
      { name: "retry", from: "tests", guidance: "sans mock\npuis une deuxième ligne" },
    ]);
    expect(commands("/saver relance implémentation")).toEqual([{ name: "retry", from: "code", guidance: undefined }]);
  });

  it("skip attend ci ou review", () => {
    expect(commands("/saver skip ci")).toEqual([{ name: "skip", what: "ci" }]);
    expect(commands("/saver skip REVIEW")).toEqual([{ name: "skip", what: "review" }]);
    expect(parseCommands("/saver skip tests")[0]).toMatchObject({ ok: false, error: expect.stringContaining("`ci` ou `review`") });
  });

  it("restart n'est confirmé que par « confirm »", () => {
    expect(commands("/saver restart")).toEqual([{ name: "restart", confirmed: false }]);
    expect(commands("/saver restart confirm")).toEqual([{ name: "restart", confirmed: true }]);
  });

  it("go et fix portent une consigne facultative", () => {
    expect(commands("/saver go")).toEqual([{ name: "go", guidance: undefined }]);
    expect(commands("/saver go mais garde l'API")).toEqual([{ name: "go", guidance: "mais garde l'API" }]);
    expect(commands("/saver fix renomme la variable")).toEqual([{ name: "fix", guidance: "renomme la variable" }]);
  });

  it("commande inconnue ou budget illisible : erreur à signaler", () => {
    expect(parseCommands("/saver danse")[0]).toMatchObject({ ok: false, error: "commande inconnue : `danse`", raw: "/saver danse" });
    expect(parseCommands("/saver budget beaucoup")[0]).toMatchObject({ ok: false });
  });
});

describe("parseBudget", () => {
  it("heures par défaut, minutes avec m", () => {
    expect(parseBudget("4h")).toBe(240);
    expect(parseBudget("2")).toBe(120);
    expect(parseBudget("90m")).toBe(90);
    expect(parseBudget("1,5h")).toBe(90);
    expect(parseBudget("0")).toBeNull();
    expect(parseBudget("x")).toBeNull();
  });
});

describe("optionOf et helpText", () => {
  it("les commandes d'option portent leur option", () => {
    expect(optionOf({ name: "plan" })).toEqual({ plan: true });
    expect(optionOf({ name: "opus" })).toEqual({ opus: true });
    expect(optionOf({ name: "budget", minutes: 30 })).toEqual({ budgetMin: 30 });
    expect(optionOf({ name: "no-chrome" })).toEqual({ noChrome: true });
    expect(optionOf({ name: "effort", level: "low" })).toEqual({ effort: "low" });
    expect(optionOf({ name: "stop" })).toBeNull();
  });

  it("l'aide liste chaque commande sans en déclencher une", () => {
    const text = helpText();
    for (const c of [
      "status",
      "retry",
      "skip ci",
      "skip review",
      "plan",
      "go",
      "stop",
      "abort",
      "fix",
      "next",
      "effort low|medium|high",
      "opus",
      "budget",
      "no-chrome",
      "restart confirm",
    ]) {
      expect(text).toContain(`/saver ${c}`);
    }
    expect(parseCommands(text)).toEqual([]);
  });
});
