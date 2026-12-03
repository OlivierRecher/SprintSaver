/**
 * Manifeste d'un plugin, `sprintsaver-plugin.yaml` à la racine de son dossier (ADR, amendement 9).
 * Strict : une clé inconnue (faute de frappe) est une erreur plutôt qu'un réglage ignoré en silence.
 */
import { z } from "zod";
import { TICKET_EVENTS } from "../contracts.js";

export const MANIFEST_FILE = "sprintsaver-plugin.yaml";
/** Identifiant réservé au plugin implicite de l'utilisateur (`~/.sprintsaver/skills/`). */
export const USER_PLUGIN_ID = "user";

export const PluginIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "identifiant en minuscules : lettres, chiffres, « . », « _ » ou « - »")
  .refine((id) => id !== USER_PLUGIN_ID, `« ${USER_PLUGIN_ID} » est réservé`);

export const PluginManifestSchema = z
  .object({
    id: PluginIdSchema.describe("Identifiant, identique au nom du dossier (ex. acme.qualite)."),
    name: z.string().optional().describe("Nom lisible."),
    description: z.string().optional().describe("Ce que fait le plugin, en une phrase."),
    // YAML lit `version: 1.0` ou `version: 2` comme un nombre.
    version: z.union([z.string(), z.number().transform(String)]).default("0.0.0"),
    projects: z.array(z.string().min(1)).optional().describe("Projets concernés (clé `name` de la config). Absent : tous."),
    checks: z
      .array(
        z
          .object({
            name: z.string().min(1),
            run: z.string().min(1).describe("Commande shell lancée dans le worktree du ticket, après la commande de test."),
            timeoutMin: z.number().int().positive().optional().describe("Délai maximal. Défaut : limits.commandTimeoutMin."),
          })
          .strict(),
      )
      .default([])
      .describe("Commandes à faire passer avant la review (lint, typecheck…). Un échec part en correction comme un test rouge."),
    reviewers: z
      .array(
        z
          .object({
            name: z.string().min(1),
            skill: z.string().min(1).describe("Chemin du skill de l'angle de review, relatif au dossier du plugin."),
          })
          .strict(),
      )
      .default([])
      .describe("Sessions de review supplémentaires ; leurs findings bloquants partent en correction."),
    events: z
      .array(
        z
          .object({
            on: z.enum(TICKET_EVENTS),
            run: z.string().min(1).describe("Commande shell lancée dans le dossier du plugin, l'événement en JSON sur l'entrée standard."),
          })
          .strict(),
      )
      .default([])
      .describe("Commandes lancées sur un événement du ticket. Elles ne bloquent jamais le ticket."),
  })
  .strict();
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** Manifeste de départ de `sprintsaver plugin new`, commenté. */
export function manifestTemplate(id: string): string {
  return `# Plugin SprintSaver (ADR, amendement 9). Référence : sprintsaver skill
id: "${id}"
name: "${id}"
description: ""
version: 0.1.0
# projects: [mon-projet]        # absent : tous les projets

# Commandes à faire passer avant la review, après la commande de test du projet.
checks: []
#  - name: lint
#    run: npm run lint

# Sessions de review supplémentaires, chacune guidée par son skill.
reviewers: []
#  - name: sécurité
#    skill: reviewers/securite.md

# Commandes lancées sur un événement (ticket.picked, ticket.blocked, ticket.delivered, mr.reworked).
# L'événement arrive en JSON sur l'entrée standard ; la commande ne bloque jamais le ticket.
events: []
#  - on: ticket.delivered
#    run: ./notifier.sh

# Skills : place-les sous skills/, même arborescence que les skills de SprintSaver
# (skills/phases/review/SKILL.md…). Un fichier s'ajoute au skill de l'outil, ou le remplace
# avec « mode: replace » dans son frontmatter.
`;
}
