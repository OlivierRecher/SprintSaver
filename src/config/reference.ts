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
  appendComment(doc, ["effort", "levels"], EFFORT_LEVELS_EXAMPLE);
  doc.commentBefore = [
    " Config de SprintSaver (~/.sprintsaver/config.yaml), générée par `sprintsaver config default`.",
    " Toutes les clés ont une valeur par défaut, sauf forge et projects, écrits par `sprintsaver init`.",
    " GitHub : forge.kind = github, forge.url = https://github.com (ou ton instance), path = owner/repo.",
    " Vérifier une config : sprintsaver config check. Autocomplétion : sprintsaver config schema.",
  ].join("\n");
  return doc.toString({ lineWidth: 0 });
}

/** Exemple de surcharge des niveaux d'effort (ADR, amendement 13) : leur valeur par défaut est vide. */
const EFFORT_LEVELS_EXAMPLE = [
  "Exemple :",
  "  levels:",
  "    low:",
  "      phases:",
  "        implement: { model: claude-opus-5-5, effort: high }",
  "      steps: { retro: true }",
  "    high:",
  "      limits: { testFix: 10, maxDurationMin: 360 }",
];

/** Ajoute des lignes de commentaire avant la clé au bout de `path`. */
function appendComment(doc: Document, path: string[], lines: string[]): void {
  const parent = path.length > 1 ? doc.getIn(path.slice(0, -1), true) : doc.contents;
  if (!isMap(parent)) return;
  const pair = parent.items.find((p) => isScalar(p.key) && p.key.value === path[path.length - 1]);
  if (!pair || !isScalar(pair.key)) return;
  pair.key.commentBefore = [pair.key.commentBefore, ...lines.map((l) => ` ${l}`)].filter(Boolean).join("\n");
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
