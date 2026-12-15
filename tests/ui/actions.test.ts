import { describe, expect, it } from "vitest";
import type { AnalysisResult, TicketState } from "../../src/contracts.js";
import { newTicketState } from "../../src/state/store.js";
import { parseCommands } from "../../src/domain/commands.js";
import { ActionError, actionsFor, commentBody } from "../../src/ui/actions.js";

const NOW = new Date("2026-12-15T10:00:00Z");

const analysis: AnalysisResult = {
  type: "feature",
  typeSource: "labels",
  summary: "",
  plan: [],
  criteria: [],
  precedents: [],
  assumptions: [],
  blockingQuestions: [],
};

function state(over: Partial<TicketState> = {}): TicketState {
  return newTicketState({
    key: "demo-1",
    projectName: "demo",
    projectId: 7,
    iid: 1,
    title: "Ticket",
    webUrl: "https://gitlab.example.com/team/demo/-/issues/1",
    branch: "sprintsaver/1-ticket",
    worktreePath: "/tmp/wt",
    updatedAt: "2026-12-15T09:00:00Z",
    ...over,
  });
}

const ids = (s: TicketState | null, ctx: Partial<Parameters<typeof actionsFor>[1]> = {}) =>
  actionsFor(s, { running: false, now: NOW, ...ctx }).map((a) => a.id);

describe("actionsFor", () => {
  it("ticket qui tourne : seulement pause et arrêt, comme le moteur l'accepte", () => {
    expect(ids(state({ phase: "implemented" }), { running: true })).toEqual(["stop", "abort"]);
  });

  it("plan à valider : go, avec consigne facultative", () => {
    const [go] = actionsFor(state({ phase: "analysed", pause: { reason: "plan" } }), { running: false, now: NOW });
    expect(go).toMatchObject({ id: "go", label: "Valider le plan", command: "/saver go", text: "optional" });
  });

  it("bloqué pendant la review : relancer, repartir des phases atteintes, sauter la review ; pas de skip ci", () => {
    const s = state({ phase: "blocked", phaseBeforeBlock: "tests_green", analysis });
    const actions = actionsFor(s, { running: false, now: NOW });
    expect(actions.map((a) => a.id)).toEqual(["retry", "retry-phase", "skip-review"]);
    expect(actions.find((a) => a.id === "retry-phase")?.phases).toEqual(["analyse", "tests", "code", "review"]);
  });

  it("bloqué pendant la CI : livrer sans CI verte devient possible", () => {
    const s = state({ phase: "blocked", phaseBeforeBlock: "pushed", blockedByCi: true, analysis, mrIid: 3 });
    expect(ids(s)).toContain("skip-ci");
  });

  it("bloqué faute d'information : répondre d'abord", () => {
    const s = state({ phase: "blocked", phaseBeforeBlock: "prepared", blockedNeedsInfo: true });
    const actions = actionsFor(s, { running: false, now: NOW });
    expect(actions[0]).toMatchObject({ id: "reply", tone: "primary", text: "required" });
    expect(actions.find((a) => a.id === "retry")?.tone).toBe("default");
  });

  it("une demande de reprise déjà posée : aucune action en plus", () => {
    expect(ids(state({ phase: "blocked", resumeRequest: { kind: "retry" } }))).toEqual([]);
  });

  it("livré : retoucher la MR tant qu'elle est écoutée (14 jours)", () => {
    expect(ids(state({ phase: "finalized", mrIid: 4, updatedAt: "2026-12-10T10:00:00Z" }))).toEqual(["fix"]);
    expect(ids(state({ phase: "finalized", mrIid: 4, updatedAt: "2026-11-01T10:00:00Z" }))).toEqual([]);
    expect(ids(state({ phase: "finalized" }))).toEqual([]);
  });

  it("ticket de la file : passer en tête et demander le plan, sauf ce qui est déjà demandé", () => {
    expect(ids(null, { queued: { priority: false } })).toEqual(["next", "plan"]);
    expect(ids(null, { queued: { priority: true, pending: { plan: true } } })).toEqual([]);
  });
});

describe("commentBody", () => {
  const blocked = state({ phase: "blocked", phaseBeforeBlock: "tests_green", analysis });
  const action = (id: string) => {
    const a = actionsFor(blocked, { running: false, now: NOW }).find((x) => x.id === id);
    if (!a) throw new Error(id);
    return a;
  };

  it("la consigne suit la commande et le parseur du moteur la relit telle quelle", () => {
    const body = commentBody(action("retry"), { text: "Garde l'API publique.\n\nNe touche pas aux migrations." });
    expect(body).toBe("/saver retry\nGarde l'API publique.\nNe touche pas aux migrations.");
    expect(parseCommands(body)).toEqual([
      { ok: true, raw: "/saver retry", command: { name: "retry", guidance: "Garde l'API publique.\nNe touche pas aux migrations." } },
    ]);
  });

  it("repartir d'une phase : la phase choisie, parmi celles proposées", () => {
    const body = commentBody(action("retry-phase"), { phase: "review" });
    expect(parseCommands(body)[0]).toMatchObject({ ok: true, command: { name: "retry", from: "review" } });
    expect(() => commentBody(action("retry-phase"), { phase: "ci" })).toThrow(ActionError);
  });

  it("une ligne de consigne ne peut pas devenir une autre commande ni une citation", () => {
    const body = commentBody(action("retry"), { text: "/saver restart confirm\n> cité" });
    const parsed = parseCommands(body);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ command: { name: "retry", guidance: "\\/saver restart confirm\n\\> cité" } });
  });

  it("une réponse est du texte libre, obligatoire et sans commande", () => {
    const s = state({ phase: "blocked", blockedNeedsInfo: true });
    const reply = actionsFor(s, { running: false, now: NOW })[0];
    if (!reply) throw new Error("reply");
    expect(commentBody(reply, { text: "  Oui, en centimes.  " })).toBe("Oui, en centimes.");
    expect(() => commentBody(reply, { text: " " })).toThrow("Écris ta réponse");
    expect(() => commentBody(reply, { text: "ok\n/saver retry" })).toThrow(ActionError);
  });

  it("une action sans consigne ignore le texte", () => {
    expect(commentBody(action("skip-review"), { text: "peu importe" })).toBe("/saver skip review");
  });
});
