import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { configJsonSchema, defaultConfigYaml } from "../../src/config/reference.js";
import { ConfigSchema } from "../../src/config/schema.js";

describe("référence de la config", () => {
  it("la config par défaut est valide, commentée, et sans jeton", () => {
    const text = defaultConfigYaml();
    expect(ConfigSchema.safeParse(YAML.parse(text)).success).toBe(true);
    expect(text).toContain("limits:\n  # Délai d'une commande (setup, tests, checks).\n  commandTimeoutMin: 20");
    expect(text).toContain("  # Niveau des tickets sans choix explicite : low, medium ou high.\n  default: medium");
    // Niveaux d'effort : surcharges vides par défaut, un exemple commenté les montre.
    expect(text).toContain("  #         implement: { model: claude-opus-5-5, effort: high }");
    expect(text).toContain("  #       limits: { testFix: 10, maxDurationMin: 360 }\n  levels: {}");
    expect(text).toContain("# Lance les tests ; doit sortir en code 0 quand tout passe.");
    expect(text).not.toMatch(/token/i);
  });

  it("le JSON Schema décrit chaque clé de premier niveau", () => {
    const schema = configJsonSchema() as { properties: Record<string, { description?: string }> };
    const missing = Object.entries(schema.properties)
      .filter(([, v]) => !v.description)
      .map(([k]) => k);
    expect(missing).toEqual([]);
  });
});
