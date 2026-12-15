import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toolRoot } from "../../src/config/paths.js";

describe("toolRoot", () => {
  it("désigne la racine de l'outil : skills/ et ui/ y sont, chemin décodé (espaces, accents)", () => {
    const root = toolRoot();
    expect(root).not.toMatch(/%[0-9A-F]{2}/i);
    expect(existsSync(join(root, "skills", "phases"))).toBe(true);
    expect(existsSync(join(root, "ui", "styles.css"))).toBe(true);
  });
});
