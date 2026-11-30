import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { configJsonSchema, defaultConfigYaml } from "../../src/config/reference.js";
import { ConfigSchema } from "../../src/config/schema.js";

describe("référence de la config", () => {
  it("la config par défaut est valide, commentée, et sans jeton", () => {
    const text = defaultConfigYaml();
    expect(ConfigSchema.safeParse(YAML.parse(text)).success).toBe(true);
    expect(text).toContain("# Plafonds : au-delà, le ticket passe « bloqué ».\nlimits:");
    expect(text).toContain("  # Corrections après tests rouges, avant blocage.\n  testFix: 5");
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
