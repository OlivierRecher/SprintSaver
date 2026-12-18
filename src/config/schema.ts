import { z } from "zod";

/** Phases agent (une session Claude chacune). */
export const AGENT_PHASES = [
  "analyse",
  "write-tests",
  "implement",
  "test-fix",
  "review",
  "review-fix",
  "verify-criteria",
  "ci-fix",
  "rework",
  "rebase-fix",
  "mr-writeup",
  "ui-captures",
  "retro",
] as const;
export type AgentPhase = (typeof AGENT_PHASES)[number];

/** Phases qui pilotent Chrome par défaut : voir le résultat (review) et le capturer (ui-captures). */
export const DEFAULT_CHROME_PHASES: readonly AgentPhase[] = ["ui-captures", "review"];

export const TICKET_TYPES = ["bug", "feature"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

export const OPUS = "claude-opus-5-5";
export const SONNET = "claude-sonnet-5-5";

export const DEFAULT_PHASE_MODELS: Record<AgentPhase, string> = {
  analyse: OPUS,
  "write-tests": OPUS,
  implement: OPUS,
  "test-fix": OPUS,
  review: OPUS,
  "review-fix": OPUS,
  "verify-criteria": OPUS,
  "ci-fix": OPUS,
  rework: OPUS,
  "rebase-fix": OPUS,
  "mr-writeup": SONNET,
  "ui-captures": SONNET,
  retro: SONNET,
};

/**
 * Cible d'un rôle de statut : statut natif des work items (GraphQL, id global + nom) OU label du projet.
 * Chaque rôle a sa propre cible : on peut mapper « en cours » sur le statut natif « In progress » et « livré en
 * review » / « bloqué » sur des labels quand l'instance n'a pas de statut natif équivalent.
 */
export const StatusTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("native"), id: z.string().min(1), name: z.string() }),
  z.object({ kind: z.literal("label"), name: z.string().min(1) }),
]);
export type StatusTarget = z.infer<typeof StatusTargetSchema>;

const StatusMappingObject = z.object({
  inProgress: StatusTargetSchema,
  inReview: StatusTargetSchema,
  blocked: StatusTargetSchema,
});
export type StatusMapping = z.infer<typeof StatusMappingObject>;

const STATUS_ROLES = ["inProgress", "inReview", "blocked"] as const;

/** Ancien format (`mode: "native" | "labels"` pour les trois rôles à la fois) → une cible par rôle. */
function migrateLegacyStatus(v: unknown): unknown {
  if (!v || typeof v !== "object" || !("mode" in v)) return v;
  const legacy = v as Record<string, unknown> & { mode: unknown };
  const out: Record<string, unknown> = {};
  for (const role of STATUS_ROLES) {
    const r = legacy[role];
    out[role] =
      legacy.mode === "native" && r && typeof r === "object"
        ? { kind: "native", ...(r as object) }
        : legacy.mode === "labels" && typeof r === "string"
          ? { kind: "label", name: r }
          : r;
  }
  return out;
}

export const StatusMappingSchema = z.preprocess(migrateLegacyStatus, StatusMappingObject);
export type StatusRole = "inProgress" | "inReview" | "blocked";

/** Version de toolchain exigée par le dépôt, relevée par `init` (ADR, amendement 5). Documentation : non lue par le moteur. */
export const ToolchainRequirementSchema = z.object({
  tool: z.string(),
  required: z.string(),
  /** D'où vient l'exigence (CI, fichier de version, manifeste, README). */
  source: z.string().default(""),
  /** Comment les commandes fixent la version (gestionnaire de versions, chemin…). */
  pinnedBy: z.string().optional(),
});
export type ToolchainRequirement = z.infer<typeof ToolchainRequirementSchema>;

export const ProjectConfigSchema = z.object({
  /** Clé courte utilisée dans les chemins et `run <name>#<iid>`. */
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-_]*$/i)
    .describe("Clé courte du projet : chemins, `run <name>#<iid>`, skills/projects/<name>.md."),
  /** Id numérique du projet GitLab ou du dépôt GitHub. */
  id: z.number().int().describe("Id numérique du projet GitLab ou du dépôt GitHub."),
  /** path_with_namespace GitLab (« groupe/sous-groupe/projet ») ou dépôt GitHub (« owner/repo »). */
  path: z.string().describe("Chemin du projet : groupe/projet (GitLab) ou owner/repo (GitHub)."),
  /** URL de clone HTTPS (le jeton de glab ou gh est passé en en-tête au moment du clone, jamais écrit). */
  httpUrl: z.string().url().describe("URL de clone HTTPS."),
  defaultBranch: z.string().default("main").describe("Branche cible des MR."),
  stack: z.string().optional().describe("Pile technique, pour mémoire."),
  setupCommand: z.string().optional().describe("Installe les dépendances dans un worktree neuf."),
  buildCommand: z.string().optional().describe("Compile le projet (donné aux sessions)."),
  testCommand: z.string().optional().describe("Lance les tests ; doit sortir en code 0 quand tout passe."),
  testMode: z.enum(["local", "ci-only"]).default("local").describe("local : tests sur le poste ; ci-only : la CI fait foi."),
  /** Source du pipeline à surveiller après un push (GitLab ; sur GitHub, tous les workflows du commit comptent). */
  ciSource: z
    .enum(["merge_request", "branch"])
    .default("merge_request")
    .describe("Pipeline surveillé après un push (GitLab). Sur GitHub, tous les workflows du commit sont suivis."),
  /**
   * Checkout local de l'utilisateur (ex. ~/code/projet) d'où copier les fichiers ignorés par git (.env…) et les
   * cowDirs. Défaut : le clone de référence ~/.sprintsaver/repos/<name>.
   */
  localCheckout: z.string().optional().describe("Ton checkout habituel, d'où copier .env et dépendances."),
  /**
   * Fichiers ignorés par git nécessaires pour lancer les tests et l'application en local (config d'environnement
   * locale, secrets de dev…), copiés vers le worktree depuis `localCheckout` (si pas de .worktreeinclude).
   */
  worktreeInclude: z.array(z.string()).default([]).describe("Fichiers ignorés par git à copier dans chaque worktree (.env…)."),
  /** Dossiers lourds (ex. node_modules) clonés en copy-on-write depuis le clone de référence. */
  cowDirs: z.array(z.string()).default([]).describe("Dossiers lourds clonés en copy-on-write (node_modules…)."),
  status: StatusMappingSchema.describe(
    "Statut natif (GitLab) ou label pour « en cours », « livré en review », « bloqué ». Sur GitHub : labels uniquement.",
  ),
  /** Versions de toolchain exigées par le dépôt et comment les commandes les fixent (relevé par `init`). */
  toolchain: z.array(ToolchainRequirementSchema).optional().describe("Versions de toolchain relevées par init (documentation)."),
  typeLabels: z
    .object({
      bug: z.array(z.string()).default(["bug", "type::bug"]),
      feature: z.array(z.string()).default(["feature", "type::feature"]),
    })
    .default({ bug: ["bug", "type::bug"], feature: ["feature", "type::feature"] }),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

/** Forges supportées (ADR, amendement 12). Une config suit une seule forge. */
export const FORGE_KINDS = ["gitlab", "github"] as const;
export type ForgeKind = (typeof FORGE_KINDS)[number];

export const DEFAULT_FORGE_URL: Record<ForgeKind, string> = {
  gitlab: "https://gitlab.com",
  github: "https://github.com",
};

/**
 * Forge suivie et utilisateur de l'outil. Aucun jeton ici : la connexion est celle de la CLI de la forge (`glab auth
 * login` pour GitLab, ADR amendement 2 ; `gh auth login` pour GitHub, amendement 12) pour l'hôte de `url`.
 */
export const ForgeSchema = z
  .object({
    kind: z.enum(FORGE_KINDS).default("gitlab").describe("gitlab ou github."),
    url: z
      .string()
      .url()
      .optional()
      .describe("Instance (https://gitlab.com, https://github.com ou ton instance). Absent : celle de la forge."),
    /** Utilisateur de l'outil : assignee des MR/PR (toujours l'humain, jamais le bot d'un jeton de projet). */
    username: z.string().min(1).describe("Ton username sur la forge : les MR (ou PR) te sont assignées."),
    userId: z.number().int().describe("Ton id utilisateur sur la forge."),
  })
  .transform((f) => ({ ...f, url: f.url ?? DEFAULT_FORGE_URL[f.kind] }));
export type ForgeConfig = z.infer<typeof ForgeSchema>;

/**
 * Ancien format : section `gitlab` (url, username, userId, et un ancien `token` ignoré) → `forge` de type gitlab.
 * Appliqué au chargement de la config ; la sauvegarde suivante écrit `forge`.
 */
export function migrateLegacyConfig(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const { gitlab, ...rest } = raw as Record<string, unknown>;
  if (gitlab === undefined || "forge" in rest) return raw;
  if (!gitlab || typeof gitlab !== "object") return raw;
  const { token: _token, ...account } = gitlab as Record<string, unknown>;
  return { ...rest, forge: { kind: "gitlab", ...account } };
}

export const ConfigSchema = z.object({
  forge: ForgeSchema.describe("Forge suivie (GitLab ou GitHub) et ton compte. La connexion est celle de glab ou gh : aucun jeton ici."),
  /** Identité git des commits (défaut : config git globale). */
  git: z
    .object({ authorName: z.string().optional(), authorEmail: z.string().optional() })
    .default({})
    .describe("Identité des commits. Absent : config git globale."),
  triggerLabel: z.string().default("auto::ready").describe("Label qui confie un ticket à SprintSaver."),
  pollIntervalSec: z.number().int().positive().default(120).describe("Intervalle de `watch` entre deux lectures de la forge."),
  limits: z
    .object({
      testFix: z.number().int().positive().default(5).describe("Corrections après tests rouges, avant blocage."),
      review: z.number().int().positive().default(3).describe("Corrections après review, avant blocage."),
      ci: z.number().int().positive().default(3).describe("Corrections après CI rouge, avant blocage."),
      maxDurationMin: z.number().int().positive().default(180).describe("Temps de traitement actif maximal d'un ticket."),
      maxTurnsPerSession: z.number().int().positive().default(150).describe("Tours maximum d'une session Claude."),
      commandTimeoutMin: z.number().int().positive().default(20).describe("Délai d'une commande (setup, tests, checks)."),
      ciTimeoutMin: z.number().int().positive().default(60).describe("Attente maximale d'un pipeline."),
    })
    .default({
      testFix: 5,
      review: 3,
      ci: 3,
      maxDurationMin: 180,
      maxTurnsPerSession: 150,
      commandTimeoutMin: 20,
      ciTimeoutMin: 60,
    })
    .describe("Plafonds : au-delà, le ticket passe « bloqué »."),
  models: z
    .record(z.string(), z.string())
    .default({})
    .describe("Modèle par phase, ex. review: claude-opus-5-5. Absent : défaut de la phase."),
  retro: z
    .object({ enabled: z.boolean().default(true) })
    .default({ enabled: true })
    .describe("Rétro de fin de ticket : patch de skills proposé dans runs/<ticket>/retro.patch."),
  /**
   * Commandes `/saver` en commentaire de ticket ou de MR (ADR, amendement 8). L'utilisateur de l'outil
   * (`forge.username`) est toujours autorisé ; `allowedUsers` ajoute d'autres comptes.
   */
  commands: z
    .object({
      enabled: z.boolean().default(true),
      allowedUsers: z.array(z.string().min(1)).default([]).describe("Comptes autorisés en plus de toi."),
      /** Intervalle de lecture des commandes pendant qu'un ticket est traité (stop, status…). */
      livePollSec: z.number().int().positive().default(30).describe("Lecture des commandes pendant un traitement."),
    })
    .default({ enabled: true, allowedUsers: [], livePollSec: 30 })
    .describe("Commandes /saver en commentaire de ticket ou de MR."),
  /** Captures avant/après dans la MR quand le changement touche l'interface (ADR, amendement 3). */
  screenshots: z
    .object({ enabled: z.boolean().default(true) })
    .default({ enabled: true })
    .describe("Captures avant/après dans la MR."),
  /**
   * Claude in Chrome (ADR, amendement 4) : le Chrome de l'utilisateur, piloté par les sessions des phases listées
   * pour voir le résultat et faire les captures. Navigation limitée à l'hôte local par le garde-fou. Sans
   * extension connectée, les sessions se rabattent sur les outils headless.
   */
  chrome: z
    .object({
      enabled: z.boolean().default(true),
      phases: z
        .array(z.enum(AGENT_PHASES))
        .default([...DEFAULT_CHROME_PHASES])
        .describe("Phases qui pilotent Chrome."),
    })
    .default({ enabled: true, phases: [...DEFAULT_CHROME_PHASES] })
    .describe("Claude in Chrome : ton Chrome piloté pour voir le résultat et faire les captures."),
  transcripts: z
    .object({
      enabled: z.boolean().default(true),
      retentionDays: z.number().int().positive().default(30).describe("Jours avant purge."),
    })
    .default({ enabled: true, retentionDays: 30 })
    .describe("Transcripts complets des sessions dans runs/, pour le diagnostic."),
  projects: z.array(ProjectConfigSchema).default([]).describe("Projets suivis (écrits par `sprintsaver init`)."),
});
export type Config = z.infer<typeof ConfigSchema>;

/** La session de cette phase reçoit-elle le navigateur (Claude in Chrome) ? */
export function chromeFor(config: Config, phase: AgentPhase): boolean {
  return config.chrome.enabled && config.chrome.phases.includes(phase);
}

export function modelFor(config: Config, phase: AgentPhase): string {
  return config.models[phase] ?? DEFAULT_PHASE_MODELS[phase];
}
