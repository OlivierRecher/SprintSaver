import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describePlugin, installPlugin, linkPlugin, newPlugin, PluginError, removePlugin } from "../../src/plugins/install.js";
import { loadPlugins } from "../../src/plugins/registry.js";

let root: string;
let pluginsDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sprintsaver-install-"));
  pluginsDir = join(root, "plugins");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const opts = () => ({ pluginsDir });
const load = () => loadPlugins({ pluginsDir, toolSkillsDir: "/s", userSkillsDir: join(root, "skills") });

function source(
  id: string,
  manifest = `id: ${id}\nchecks:\n  - name: lint\n    run: npm run lint\nevents:\n  - on: ticket.blocked\n    run: ./alerte.sh`,
): string {
  const dir = join(root, "src", id);
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "sprintsaver-plugin.yaml"), manifest);
  return dir;
}
const copyClone = (from: string) => async (_url: string, into: string) => {
  const { cpSync } = await import("node:fs");
  cpSync(from, into, { recursive: true });
};

describe("plugin new", () => {
  it("crée un plugin valide tel quel, refuse un id invalide ou déjà pris", async () => {
    const dir = await newPlugin("acme.qualite", opts());
    expect(readFileSync(join(dir, "sprintsaver-plugin.yaml"), "utf8")).toContain('id: "acme.qualite"');
    expect(load().plugins.map((p) => p.id)).toEqual(["acme.qualite"]);
    await expect(newPlugin("acme.qualite", opts())).rejects.toThrow(PluginError);
    await expect(newPlugin("Acme Qualité", opts())).rejects.toThrow("id invalide");
    await expect(newPlugin("user", opts())).rejects.toThrow("réservé");
  });
});

describe("plugin install", () => {
  it("montre chaque commande avant d'installer, sans le dossier .git", async () => {
    let shown = "";
    const plugin = await installPlugin(
      "https://exemple/acme.git",
      async (s) => {
        shown = s;
        return true;
      },
      { ...opts(), clone: copyClone(source("acme")) },
    );
    expect(shown).toContain("check « lint » : npm run lint");
    expect(shown).toContain("sur ticket.blocked : ./alerte.sh");
    expect(plugin?.dir).toBe(join(pluginsDir, "acme"));
    expect(existsSync(join(pluginsDir, "acme", ".git"))).toBe(false);
    expect(load().plugins.map((p) => p.id)).toEqual(["acme"]);
  });

  it("refus : rien n'est installé ni laissé derrière", async () => {
    const plugin = await installPlugin("u", async () => false, { ...opts(), clone: copyClone(source("acme")) });
    expect(plugin).toBeNull();
    expect(load().plugins).toEqual([]);
    expect(load().errors).toEqual([]);
  });

  it("plugin invalide : refusé avant toute question", async () => {
    let asked = false;
    const install = installPlugin(
      "u",
      async () => {
        asked = true;
        return true;
      },
      { ...opts(), clone: copyClone(source("casse", "id: casse\nevents:\n  - on: ticket.inconnu\n    run: x")) },
    );
    await expect(install).rejects.toThrow("plugin invalide");
    expect(asked).toBe(false);
  });
});

describe("plugin link et remove", () => {
  it("un plugin lié se lit depuis son dossier ; remove ne fait que le délier", async () => {
    const dir = source("dev");
    await linkPlugin(dir, opts());
    expect(lstatSync(join(pluginsDir, "dev")).isSymbolicLink()).toBe(true);
    expect(load().plugins[0]?.manifest.checks[0]?.run).toBe("npm run lint");
    await expect(linkPlugin(dir, opts())).rejects.toThrow("déjà installé");
    expect(await removePlugin("dev", async () => false, opts())).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(load().plugins).toEqual([]);
  });

  it("remove d'un plugin installé : seulement après confirmation", async () => {
    await newPlugin("acme", opts());
    expect(await removePlugin("acme", async () => false, opts())).toBe(false);
    expect(existsSync(join(pluginsDir, "acme"))).toBe(true);
    expect(await removePlugin("acme", async () => true, opts())).toBe(true);
    expect(existsSync(join(pluginsDir, "acme"))).toBe(false);
    await expect(removePlugin("acme", async () => true, opts())).rejects.toThrow("aucun plugin");
  });
});

describe("plugin remove : id invalide", () => {
  it("refuse un id qui sortirait du dossier des plugins, sans rien supprimer", async () => {
    await newPlugin("acme", opts());
    writeFileSync(join(root, "config.yaml"), "projects: []");
    for (const id of ["..", ".", "", "../src", "acme/.."]) {
      await expect(removePlugin(id, async () => true, opts())).rejects.toThrow("aucun plugin");
    }
    expect(existsSync(join(root, "config.yaml"))).toBe(true);
    expect(existsSync(join(pluginsDir, "acme"))).toBe(true);
  });
});

describe("plugin new : manifeste lu par YAML", () => {
  it("un id numérique reste une chaîne ; une version numérique est acceptée", async () => {
    await newPlugin("123", opts());
    const dir = source("v2", "id: v2\nversion: 1.5");
    const { cpSync } = await import("node:fs");
    cpSync(dir, join(pluginsDir, "v2"), { recursive: true });
    const set = load();
    expect(set.errors).toEqual([]);
    expect(set.plugins.map((p) => [p.id, p.manifest.version])).toEqual([
      ["123", "0.1.0"],
      ["v2", "1.5"],
    ]);
  });
});

describe("describePlugin", () => {
  it("signale un plugin qui n'ajoute rien", async () => {
    await newPlugin("vide", opts());
    expect(describePlugin(load().plugins[0]!)).toContain("(n'ajoute rien)");
  });
});
