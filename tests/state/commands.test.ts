import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommandStore } from "../../src/state/commands.js";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sprintsaver-commands-"));
  file = join(dir, "sub", "commands.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("createCommandStore", () => {
  it("fichier absent : enregistrement vide, sans erreur", async () => {
    const store = createCommandStore(file);
    expect(await store.load("demo-1")).toEqual({});
    expect(await store.all()).toEqual({});
  });

  it("enregistre par ticket, crée le dossier et garde les autres tickets", async () => {
    const store = createCommandStore(file);
    await store.save("demo-1", { cursor: 4, pending: { plan: true } });
    await store.save("demo-2", { priority: 10 });
    await store.save("demo-1", { cursor: 9 });
    expect(await store.load("demo-1")).toEqual({ cursor: 9 });
    expect(await store.all()).toEqual({ "demo-1": { cursor: 9 }, "demo-2": { priority: 10 } });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ "demo-1": { cursor: 9 }, "demo-2": { priority: 10 } });
  });

  it("un enregistrement vide supprime l'entrée", async () => {
    const store = createCommandStore(file);
    await store.save("demo-1", { cursor: 4 });
    await store.save("demo-1", {});
    expect(await store.all()).toEqual({});
  });

  it("fichier abîmé : repart d'un fichier vide plutôt que de bloquer les commandes", async () => {
    const store = createCommandStore(file);
    await store.save("demo-1", { cursor: 4 });
    await writeFile(file, "{pas du json", "utf8");
    expect(await store.load("demo-1")).toEqual({});
    await store.save("demo-2", { cursor: 1 });
    expect(await store.all()).toEqual({ "demo-2": { cursor: 1 } });
  });
});
