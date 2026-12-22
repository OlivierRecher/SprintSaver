import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertSingleMode, resolveTicket } from "../../src/cli/run.js";
import { paths } from "../../src/config/paths.js";
import { createStateStore } from "../../src/state/store.js";
import type { TicketState } from "../../src/contracts.js";
import { makeConfig, makeProject } from "../helpers/fakes.js";

const gitlab = makeConfig(
  { forge: { kind: "gitlab", url: "https://gitlab.example.com", username: "me", userId: 42 } },
  makeProject({ name: "demo", path: "team/sub/demo" }),
);
const github = makeConfig(
  { forge: { kind: "github", url: "https://github.com", username: "me", userId: 42 } },
  makeProject({ name: "demo", path: "owner/demo" }),
);

describe("resolveTicket", () => {
  it.each([
    ["https://gitlab.example.com/team/sub/demo/-/issues/42"],
    ["https://gitlab.example.com/team/sub/demo/-/work_items/42"],
    ["https://gitlab.example.com/Team/Sub/Demo/-/issues/42/?tab=notes#note_1"],
    ["demo#42"],
  ])("trouve le projet et le ticket de %s", (ref) => {
    const { project, iid } = resolveTicket(gitlab, ref);
    expect(project.name).toBe("demo");
    expect(iid).toBe(42);
  });

  it("lit une URL de ticket GitHub", () => {
    expect(resolveTicket(github, "https://github.com/owner/demo/issues/7").iid).toBe(7);
  });

  it("refuse un ticket d'une autre instance que celle de la config", () => {
    expect(() => resolveTicket(gitlab, "https://gitlab.com/team/sub/demo/-/issues/42")).toThrow(/gitlab\.com.*--config/);
  });

  it("projet absent de la config : donne la commande d'init qui n'écrit rien sur la forge", () => {
    expect(() => resolveTicket(gitlab, "https://gitlab.example.com/team/autre/-/issues/3")).toThrow(
      "sprintsaver init --dry-run --project https://gitlab.example.com/team/autre --output <fichier>",
    );
  });

  it("refuse une URL qui n'est pas celle d'un ticket", () => {
    expect(() => resolveTicket(gitlab, "https://gitlab.example.com/team/sub/demo/-/merge_requests/5")).toThrow(/non reconnue/);
  });
});

describe("assertSingleMode", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "sprintsaver-run-"));
    process.env.SPRINTSAVER_HOME = home;
  });
  afterEach(() => {
    delete process.env.SPRINTSAVER_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  const state = { version: 1, key: "demo-42", phase: "blocked", branch: "sprintsaver/42-x" } as TicketState;

  it("rien d'un côté ni de l'autre : les deux modes sont permis", async () => {
    await expect(assertSingleMode("demo-42", true)).resolves.toBeUndefined();
    await expect(assertSingleMode("demo-42", false)).resolves.toBeUndefined();
  });

  it("passage isolé en cours : un run normal est refusé, sinon il écrirait sur un ticket essayé à l'écart", async () => {
    await createStateStore(paths.isolatedStateDir()).save(state);
    await expect(assertSingleMode("demo-42", false)).rejects.toThrow(/--isolated/);
    await expect(assertSingleMode("demo-42", true)).resolves.toBeUndefined();
  });

  it("ticket déjà traité normalement : --isolated est refusé, sa branche et sa MR sont celles du vrai passage", async () => {
    await createStateStore(paths.stateDir()).save(state);
    await expect(assertSingleMode("demo-42", true)).rejects.toThrow(/hors mode isolé/);
    await expect(assertSingleMode("demo-42", false)).resolves.toBeUndefined();
  });
});
