/**
 * Référence de la config, générée depuis le schéma zod (ADR, amendement 9) : JSON Schema (autocomplétion dans
 * l'éditeur) et config complète commentée (`sprintsaver config default`). Une seule source : le schéma.
 */
import YAML, { isMap, isScalar, isSeq, type Document, type Node } from "yaml";
import { z } from "zod";
import { ConfigSchema } from "./schema.js";

type JsonSchema = { description?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema };

export function configJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(ConfigSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
}

/** Projet d'exemple de la config de référence (init écrit les vrais). */
const EXAMPLE_PROJECT = {
  name: "mon-projet",
  id: 123,
  path: "groupe/mon-projet",
  httpUrl: "https://gitlab.com/groupe/mon-projet.git",
  setupCommand: "npm ci",
  testCommand: "npm test",
  status: {
    inProgress: { kind: "label", name: "sprintsaver::en-cours" },
    inReview: { kind: "label", name: "sprintsaver::en-review" },
    blocked: { kind: "label", name: "sprintsaver::bloque" },
  },
};

/** Config complète, valeurs par défaut et un projet d'exemple, chaque clé précédée de sa description. */
export function defaultConfigYaml(): string {
  const config = ConfigSchema.parse({ forge: { kind: "gitlab", username: "ton-username", userId: 0 }, projects: [EXAMPLE_PROJECT] });
  const doc = new YAML.Document(config);
  annotate(doc, doc.contents, configJsonSchema() as JsonSchema);
  doc.commentBefore = [
    " Config de SprintSaver (~/.sprintsaver/config.yaml), générée par `sprintsaver config default`.",
    " Toutes les clés ont une valeur par défaut, sauf forge et projects, écrits par `sprintsaver init`.",
    " GitHub : forge.kind = github, forge.url = https://github.com (ou ton instance), path = owner/repo.",
    " Vérifier une config : sprintsaver config check. Autocomplétion : sprintsaver config schema.",
  ].join("\n");
  return doc.toString({ lineWidth: 0 });
}

function annotate(doc: Document, node: Node | null, schema: JsonSchema | undefined): void {
  if (!schema) return;
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isScalar(pair.key)) continue;
      const child = schema.properties?.[String(pair.key.value)];
      if (child?.description) pair.key.commentBefore = ` ${child.description}`;
      annotate(doc, pair.value as Node | null, child);
    }
  } else if (isSeq(node)) {
    for (const item of node.items) annotate(doc, item as Node | null, schema.items);
  }
}
