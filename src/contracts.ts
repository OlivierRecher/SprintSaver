/**
 * Contrats partagés entre modules. Chaque module implémente son interface ;
 * le moteur (engine/) ne dépend que de ces interfaces, ce qui permet de le tester avec des doubles.
 */
import type { z } from "zod";
import type { AgentPhase, ProjectConfig, StatusRole, TicketType } from "./config/schema.js";
import type { RetryPhase, TicketOptions } from "./domain/commands.js";
import type { SessionSettings } from "./config/effort.js";

// ---------------------------------------------------------------------------
// GitLab
// ---------------------------------------------------------------------------

export interface GitLabUser {
  id: number;
  username: string;
  name: string;
}

export interface IssueSummary {
  projectId: number;
  iid: number;
  title: string;
  state: "opened" | "closed";
  webUrl: string;
  labels: string[];
}

export interface Issue extends IssueSummary {
  description: string;
  /** "issue" | "incident" | "task" | ... (champ issue_type GitLab, en minuscules) */
  issueType: string;
  authorUsername: string;
  createdAt: string;
}

export interface Note {
  id: number;
  authorUsername: string;
  body: string;
  createdAt: string;
}

/** Ticket ou MR portant un commentaire. */
export interface NoteTarget {
  kind: "issue" | "mr";
  projectId: number;
  iid: number;
}

/** Fil de discussion d'une MR (résolvable) avec ses commentaires, le plus ancien d'abord. */
export interface MrThread {
  id: string;
  notes: Note[];
  /** Fichier et ligne commentés, pour un commentaire sur le diff. */
  file?: string;
  line?: number;
}

export interface QueuedIssue {
  project: ProjectConfig;
  iid: number;
  title: string;
  /** Date d'ajout du label déclencheur (ISO), utilisée pour l'ordre FIFO. */
  labeledAt: string;
}

/** Utilisateur de la forge désigné par la config (assignee des MR). */
export interface ForgeUserRef {
  id: number;
  username: string;
}

export interface MrPatch {
  title?: string;
  description?: string;
  assignees?: ForgeUserRef[];
}

export interface MrRef {
  iid: number;
  webUrl: string;
}

export interface MrSummary extends MrRef {
  title: string;
  state: string;
  mergedAt?: string | null;
}

export type PipelineStatus =
  | "created"
  | "waiting_for_resource"
  | "preparing"
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "canceled"
  | "skipped"
  | "manual"
  | "scheduled";

export interface Pipeline {
  id: number;
  status: PipelineStatus;
  sha: string;
  ref: string;
  webUrl: string;
}

export interface Job {
  id: number;
  name: string;
  stage: string;
  status: string;
  webUrl: string;
  allowFailure: boolean;
  /** Projet du job s'il diffère du projet du ticket (jobs de pipelines enfants d'un autre projet). */
  projectId?: number;
}

/** Résultat d'une attente de pipeline. */
export type PipelineOutcome =
  | { kind: "success"; pipeline: Pipeline }
  | { kind: "failed"; pipeline: Pipeline; failedJobs: Job[] }
  | { kind: "canceled"; pipeline: Pipeline }
  | { kind: "none" } // aucun pipeline créé pour ce sha (pas de CI)
  /** Pipeline en attente : aucun runner en ligne ne peut prendre ses jobs (tous `stuck`). */
  | { kind: "no-runner"; pipeline: Pipeline }
  | { kind: "timeout"; pipeline?: Pipeline };

export interface GitLabApi {
  currentUser(): Promise<GitLabUser>;

  /** Tickets ouverts portant `label` dans les projets donnés, triés du plus ancien étiquetage au plus récent. */
  listQueuedIssues(projects: ProjectConfig[], label: string): Promise<QueuedIssue[]>;

  getIssue(projectId: number, iid: number): Promise<Issue>;
  /** Commentaires humains (notes système exclues), ordre chronologique. */
  getIssueNotes(projectId: number, iid: number): Promise<Note[]>;
  getLinkedIssues(projectId: number, iid: number): Promise<Issue[]>;
  /**
   * Télécharge les images (uploads markdown `![..](/uploads/...)`) référencées dans les textes donnés.
   * Retourne les chemins locaux écrits dans destDir.
   */
  downloadImages(project: ProjectConfig, texts: string[], destDir: string): Promise<string[]>;
  /** Comme `downloadImages`, avec en plus les images qui n'ont pas pu être téléchargées (optionnel). */
  downloadImagesDetailed?(
    project: ProjectConfig,
    texts: string[],
    destDir: string,
  ): Promise<{ saved: string[]; failed: { url: string; status?: number }[] }>;

  addLabel(projectId: number, iid: number, label: string): Promise<void>;
  removeLabel(projectId: number, iid: number, label: string): Promise<void>;
  updateIssueDescription(projectId: number, iid: number, description: string): Promise<void>;
  comment(projectId: number, iid: number, body: string): Promise<void>;
  /** Comme `comment`, avec l'id du commentaire créé (pour le mettre à jour ensuite). */
  postNote(projectId: number, iid: number, body: string): Promise<number>;
  updateNote(projectId: number, iid: number, noteId: number, body: string): Promise<void>;
  /** Commentaires humains d'une MR (notes système exclues), ordre chronologique. */
  getMrNotes(projectId: number, mrIid: number): Promise<Note[]>;
  commentMr(projectId: number, mrIid: number, body: string): Promise<void>;
  /** Réaction (emoji GitLab, ex. `white_check_mark`) sur un commentaire ; sans effet si déjà posée. */
  reactToNote(target: NoteTarget, noteId: number, emoji: string): Promise<void>;
  /** Fils de discussion non résolus d'une MR (commentaires sur le diff et fils résolvables). */
  listOpenMrThreads(projectId: number, mrIid: number): Promise<MrThread[]>;
  replyToMrThread(projectId: number, mrIid: number, threadId: string, body: string): Promise<void>;
  resolveMrThread(projectId: number, mrIid: number, threadId: string): Promise<void>;
  /** Supprime une branche du remote (sans erreur si elle n'existe pas). */
  deleteBranch(projectId: number, branch: string): Promise<void>;
  setStatus(project: ProjectConfig, iid: number, role: StatusRole): Promise<void>;

  findOpenMrForBranch(projectId: number, sourceBranch: string): Promise<MrRef | null>;
  createDraftMr(input: {
    projectId: number;
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description: string;
  }): Promise<MrRef>;
  /** `assignees` remplace les assignés : par id sur GitLab, par username sur GitHub. */
  updateMr(projectId: number, mrIid: number, patch: MrPatch): Promise<void>;
  /** Retire le préfixe Draft du titre. */
  markMrReady(projectId: number, mrIid: number): Promise<void>;
  /**
   * Téléverse un fichier dans les uploads du projet (POST /projects/:id/uploads).
   * Retourne le markdown à insérer (`![nom](/uploads/<secret>/nom.png)`) et l'URL relative.
   */
  uploadFile(projectId: number, filePath: string): Promise<{ markdown: string; url: string }>;

  /**
   * Attend la fin du pipeline correspondant à `sha` (pipeline de MR si mrIid fourni et ciSource=merge_request,
   * sinon pipeline de branche). Poll toutes les `pollMs`. Rend `no-runner` sans attendre la fin si le pipeline
   * est en attente et qu'aucun runner ne peut prendre ses jobs.
   */
  waitForPipeline(input: {
    project: ProjectConfig;
    sha: string;
    branch: string;
    mrIid?: number;
    timeoutMs: number;
    pollMs?: number;
    /** Délai max d'apparition d'un pipeline avant de conclure "none". */
    appearTimeoutMs?: number;
  }): Promise<PipelineOutcome>;
  /** Relance les jobs donnés puis attend la fin du pipeline. */
  retryJobsAndWait(input: {
    project: ProjectConfig;
    pipeline: Pipeline;
    jobs: Job[];
    timeoutMs: number;
    pollMs?: number;
  }): Promise<PipelineOutcome>;
  /** Dernier pipeline terminé de la branche donnée (ou null). */
  latestFinishedPipeline(projectId: number, ref: string): Promise<Pipeline | null>;
  /** Jobs en échec (hors allow_failure) d'un pipeline terminé, pipelines aval compris, nommés comme dans `PipelineOutcome`. */
  pipelineFailedJobs(projectId: number, pipelineId: number): Promise<Job[]>;
  /** Fin du log d'un job (tronqué à maxChars depuis la fin). */
  jobLog(projectId: number, jobId: number, maxChars?: number): Promise<string>;

  // --- lecture seule, exposé aux agents via MCP ---
  searchIssues(projectId: number, query: string, state: "opened" | "closed" | "all", limit?: number): Promise<IssueSummary[]>;
  closingMrs(projectId: number, iid: number): Promise<MrSummary[]>;
  /** Diff unifié d'une MR, tronqué à maxChars. */
  mrDiff(projectId: number, mrIid: number, maxChars?: number): Promise<string>;
}

// ---------------------------------------------------------------------------
// Git / worktrees
// ---------------------------------------------------------------------------

export interface CommandResult {
  exitCode: number;
  /** stdout+stderr entrelacés, tronqués depuis le début si trop longs. */
  output: string;
  timedOut: boolean;
  durationMs: number;
}

export type RebaseResult = { ok: true } | { ok: false; conflictedFiles: string[] };

export interface GitOps {
  /** Clone (si absent) puis fetch le clone de référence. Retourne son chemin. */
  ensureReferenceClone(project: ProjectConfig): Promise<string>;
  /** Le remote a-t-il cette branche ? */
  remoteBranchExists(project: ProjectConfig, branch: string): Promise<boolean>;
  /**
   * Crée le worktree `wtPath` sur `branch`. Si la branche existe sur le remote, la reprend ;
   * sinon la crée depuis origin/<defaultBranch>. Si le worktree existe déjà, le réutilise.
   */
  createOrReuseWorktree(project: ProjectConfig, branch: string, wtPath: string): Promise<{ reused: boolean }>;
  /** Copie .worktreeinclude / worktreeInclude, clone COW des cowDirs, lance setupCommand. */
  prepareWorktree(project: ProjectConfig, wtPath: string, timeoutMs: number): Promise<void>;
  removeWorktree(project: ProjectConfig, wtPath: string): Promise<void>;
  /**
   * Crée `basePath`, worktree détaché sur le merge-base entre HEAD de `wtPath` et origin/<defaultBranch>
   * (l'état « avant » du ticket). Un dossier existant à cet endroit est d'abord supprimé.
   */
  createBaseWorktree(project: ProjectConfig, wtPath: string, basePath: string): Promise<void>;
  /**
   * Crée `wtPath`, worktree détaché sur origin/<defaultBranch> tel que fetché par `ensureReferenceClone`
   * (analyse et vérification des commandes par `init`). Un dossier existant à cet endroit est d'abord supprimé.
   */
  createDetachedWorktree(project: ProjectConfig, wtPath: string): Promise<void>;
  /** Annule les modifications non commitées (fichiers suivis restaurés, non suivis non ignorés supprimés). */
  discardChanges(wtPath: string): Promise<void>;

  /** `git add -A` + commit. Retourne le sha, ou null s'il n'y avait rien à commiter. */
  commitAll(wtPath: string, message: string): Promise<string | null>;
  /** Push de la branche courante vers origin (force-with-lease si force). */
  push(wtPath: string, branch: string, opts?: { force?: boolean }): Promise<void>;
  headSha(wtPath: string): Promise<string>;
  /** Remet l'arbre de travail et l'index au contenu du commit `sha` (sans déplacer HEAD), fichiers ignorés gardés. */
  restoreTree(wtPath: string, sha: string): Promise<void>;
  /** Diff de HEAD (et de l'arbre de travail) par rapport au merge-base avec origin/<defaultBranch>. */
  diffAgainstBase(project: ProjectConfig, wtPath: string): Promise<string>;
  /** Diff entre deux refs. */
  diffRange(wtPath: string, from: string, to: string): Promise<string>;
  /** Fichiers modifiés non commités ? */
  isDirty(wtPath: string): Promise<boolean>;

  /** fetch puis rebase sur origin/<defaultBranch>. En cas de conflit, laisse le rebase en cours. */
  rebaseOnDefault(project: ProjectConfig, wtPath: string): Promise<RebaseResult>;
  /**
   * `git add -A` + `rebase --continue` (sans éditeur). Peut renvoyer de nouveaux conflits. Si des fichiers
   * contiennent encore des marqueurs de conflit, rien n'est ajouté ni continué : renvoie ces fichiers
   * (`ok: false`), le rebase reste arrêté sur le même commit.
   */
  rebaseContinue(wtPath: string): Promise<RebaseResult>;
  /** Annule le rebase en cours ; sans effet s'il n'y en a pas. */
  rebaseAbort(wtPath: string): Promise<void>;

  /** Exécute une commande shell dans le worktree. */
  run(wtPath: string, command: string, timeoutMs: number): Promise<CommandResult>;
}

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

export interface AgentRunRequest<T> {
  phase: AgentPhase;
  ticketType: TicketType;
  project: ProjectConfig;
  ticketKey: string;
  worktreePath: string;
  /** Message utilisateur de la session. */
  prompt: string;
  /** Contexte additionnel ajouté au prompt système après les skills (ticket, analyse...). */
  context?: string;
  /** Schéma zod de la sortie structurée attendue. */
  outputSchema: z.ZodType<T>;
  /** N° d'itération de la phase (pour nommer le transcript). */
  iteration: number;
  /** Dossiers modifiables en plus du worktree et des dossiers temporaires (ex. worktree « avant » des captures). */
  extraWritableRoots?: string[];
  /**
   * Skills de type à charger à la place de `ticketType` (ex. les deux quand le type n'est pas encore
   * tranché, à l'analyse). Absent : `[ticketType]`.
   */
  typeSkills?: TicketType[];
  /**
   * Arrêt immédiat (2e Ctrl+C) : interrompt la session en cours, qui échoue avec
   * `AgentRunError(..., "aborted")`.
   */
  abortSignal?: AbortSignal;
  /** Modèle, effort, Chrome et tours de la session, tirés du niveau d'effort du ticket (`config/effort.ts`). */
  session: SessionSettings;
  /** Skills ajoutés à ceux de la phase (ex. l'angle d'un reviewer de plugin), après le skill projet. */
  extraSkills?: ExtraSkill[];
}

export interface ExtraSkill {
  /** Identifiant affiché dans `skillsLoaded` (ex. "reviewer:acme.qualite/sécurité"). */
  id: string;
  title: string;
  text: string;
}

export interface AgentRunResult<T> {
  output: T;
  numTurns: number;
  durationMs: number;
  costUsd?: number;
  transcriptPath?: string;
  skillsLoaded: string[];
}

export class AgentRunError extends Error {
  constructor(
    message: string,
    readonly phase: AgentPhase,
    readonly reason: "max_turns" | "invalid_output" | "execution_error" | "aborted",
  ) {
    super(message);
  }
}

/** Commande du projet (setup…) en échec : la sortie brute est gardée pour en tirer un extrait utile. */
export class ProjectCommandError extends Error {
  constructor(
    /** Étape, telle qu'affichée : « setup du projet ». */
    readonly step: string,
    readonly command: string,
    /** « code 1 » ou « timeout après … ». */
    readonly why: string,
    readonly output: string,
  ) {
    super(`${step} en échec (${why})`);
    this.name = "ProjectCommandError";
  }
}

export interface AgentRunner {
  run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>>;
}

// ---------------------------------------------------------------------------
// Plugins (ADR, amendement 9)
// ---------------------------------------------------------------------------

/** Commande d'un plugin lancée avec la commande de test ; un échec part en correction comme un test rouge. */
export interface PluginCheck {
  plugin: string;
  name: string;
  run: string;
  timeoutMin?: number;
}

/** Session de review supplémentaire, guidée par le skill du plugin. */
export interface PluginReviewer {
  plugin: string;
  name: string;
  /** Contenu du skill, sans frontmatter. */
  skill: string;
}

export const TICKET_EVENTS = ["ticket.picked", "ticket.blocked", "ticket.delivered", "mr.reworked"] as const;
export type TicketEventName = (typeof TICKET_EVENTS)[number];

/** Événement transmis en JSON sur l'entrée standard des commandes `events` des plugins. */
export interface TicketEvent {
  event: TicketEventName;
  project: string;
  iid: number;
  title: string;
  issueUrl: string;
  branch: string;
  mrUrl?: string;
  /** Raison du blocage (`ticket.blocked`). */
  reason?: string;
}

/** Ce que les plugins apportent au moteur. Sans plugin : aucune commande, aucun reviewer, aucun événement. */
export interface Extensions {
  checks(project: string): PluginCheck[];
  reviewers(project: string): PluginReviewer[];
  /** Lance les commandes abonnées à l'événement. Ne lève jamais. */
  emit(event: TicketEvent): Promise<void>;
}

// ---------------------------------------------------------------------------
// État d'un ticket
// ---------------------------------------------------------------------------

export const TICKET_PHASES = [
  "picked",
  "prepared",
  "analysed",
  "tests_written",
  "implemented",
  "tests_green",
  "reviewed",
  "pushed",
  "ci_green",
  "finalized",
] as const;
export type TicketPhase = (typeof TICKET_PHASES)[number] | "blocked";

export interface Criterion {
  /** Index de la case : description d'abord, puis commentaires (0-based). */
  index: number;
  text: string;
  checkedInitially: boolean;
  /** Commentaire d'où vient la case ; absent pour une case de la description. */
  noteId?: number;
  noteAuthor?: string;
  testable?: boolean;
  /** Raison si non testable. */
  reason?: string;
}

export interface TestEntry {
  name: string;
  file: string;
  change: "added" | "modified";
  /** Indices des critères prouvés par ce test. */
  criteria: number[];
  explanation: string;
}

export interface Finding {
  severity: "blocking" | "nit";
  category: string;
  file?: string;
  line?: number;
  description: string;
}

/**
 * Jusqu'où un précédent s'applique (ADR, amendement 14) : `same-fix` (même cause, même zone, la solution passée
 * s'applique), `doubt` (ressemblance non confirmée, à vérifier), `context` (conventions, piste écartée), `none`.
 */
export const PRECEDENT_MATCHES = ["same-fix", "doubt", "context", "none"] as const;
export type PrecedentMatch = (typeof PRECEDENT_MATCHES)[number];

export interface Precedent {
  /** Référence : #iid, !mr ou sha. */
  ref: string;
  match: PrecedentMatch;
  why: string;
  /** MR (iid) qui portent la solution du précédent. */
  mrs: number[];
  /** Commits (sha) qui portent la solution, quand elle n'est pas passée par une MR. */
  commits: string[];
  /** Le ticket ou un commentaire désigne ce précédent comme la solution à reprendre : pas de vérification. */
  explicit: boolean;
}

/** Solution d'un ou plusieurs précédents `same-fix`, transmise aux phases de code et à la review. */
export interface PrecedentReuse {
  refs: string[];
  /** Diff des MR et commits des précédents, sans lockfiles ni fichiers générés, borné. */
  diff: string;
}

export interface AnalysisResult {
  type: TicketType;
  typeSource: "labels" | "issue_type" | "agent";
  summary: string;
  plan: string[];
  criteria: Criterion[];
  precedents: Precedent[];
  assumptions: string[];
  blockingQuestions: string[];
  /** Solution reprise d'un précédent sûr (amendement 14). */
  reuse?: PrecedentReuse;
  /** Solution reprise puis écartée : les tests ne passaient pas avec elle. L'implémentation est repartie de zéro. */
  reuseAbandoned?: { refs: string[]; reason: string };
}

export interface CriterionProof {
  index: number;
  proven: boolean;
  tests: string[];
  reason: string;
}

export interface TicketState {
  version: 1;
  key: string;
  projectName: string;
  projectId: number;
  iid: number;
  title: string;
  webUrl: string;
  phase: TicketPhase;
  /** Phase atteinte avant un blocage (pour info). */
  phaseBeforeBlock?: TicketPhase;
  branch: string;
  worktreePath: string;
  startedAt: string;
  updatedAt: string;
  resumeCount: number;
  counters: { testFix: number; review: number; ci: number };
  /** sha de HEAD au moment de la dernière review complète (pour les re-reviews sur delta). */
  reviewedSha?: string;
  baseShaAtStart?: string;
  mrIid?: number;
  mrUrl?: string;
  analysis?: AnalysisResult;
  tests: TestEntry[];
  nits: Finding[];
  proofs: CriterionProof[];
  flakyJobs: string[];
  /** Shas dont les jobs en échec ont déjà été relancés une fois (survit à un crash). */
  ciRetriedShas?: string[];
  /** Branche réécrite localement (rebase) pas encore poussée ni validée par la CI. */
  pendingForcePush?: boolean;
  blockedReason?: string;
  /** Ticket dont la prise en charge a été commentée. */
  pickupCommented?: boolean;
  /** Un pipeline a déjà été observé pour ce ticket : un « aucun pipeline » ultérieur n'est plus « pas de CI ». */
  ciSeen?: boolean;
  /** Dernier sha validé par la CI (vert, vert après relance, projet sans CI, ou CI sautée faute de runner). */
  ciGreenSha?: string;
  /** Pipeline de `ciGreenSha` resté en attente faute de runner : CI non exécutée (signalé dans la MR). */
  ciNoRunnerPipelineUrl?: string;
  /** Bloqué par la boucle CI : `run --accept-ci` peut livrer quand même. */
  blockedByCi?: boolean;
  /** CI rouge acceptée par l'utilisateur pour `ciGreenSha` (`run --accept-ci`, signalé dans la MR). */
  ciAccepted?: boolean;
  /** Temps de traitement actif cumulé (ms), hors périodes où l'outil était arrêté. Absent : 0. */
  activeMs?: number;
  /** Le worktree doit être recréé depuis le remote à la prochaine préparation (nouveau passage). */
  recreateWorktree?: boolean;
  /** Commits du ticket déjà présents sur la branche à la préparation (`git log --oneline`), le plus récent d'abord. */
  priorCommits?: string[];
  /** Des tests ont changé depuis la dernière vérification des critères : les preuves sont à refaire. */
  proofsStale?: boolean;
  /** Rebase avec conflits terminé mais résolution pas encore relue (fichiers en conflit). */
  pendingRebaseReview?: string[];
  /** Images du ticket qui n'ont pas pu être téléchargées (URL et statut HTTP éventuel). */
  imagesFailed?: string[];
  /** Sous-étapes de la livraison déjà faites (reprise idempotente de la finalisation). */
  deliverySteps?: DeliverySteps;
  /** Options du ticket posées par des commandes `/saver` (ADR, amendement 8). */
  options?: TicketOptions;
  /** Consignes données par les commandes (`retry`, `go`, `fix`), transmises aux sessions. */
  guidance?: string[];
  /** Demande de reprise posée par une commande, consommée au prochain passage du moteur. */
  resumeRequest?: ResumeRequest;
  /** Ticket en pause : le plan attend `go` (`plan`), ou `stop`/`abort` ont arrêté le traitement. */
  pause?: { reason: "plan" | "stop" };
  /** Bloqué faute d'information : une réponse de l'auteur du ticket relance l'analyse. */
  blockedNeedsInfo?: boolean;
  /** Date du blocage, posée juste avant son commentaire : seuls les commentaires postérieurs y répondent. */
  blockedAt?: string;
  /** Id du commentaire de statut du ticket, mis à jour en place à chaque phase. */
  statusNoteId?: number;
  /** La review a été sautée (`skip review`) : signalé dans la MR. */
  reviewSkipped?: boolean;
  /** Retouche de la MR livrée en cours (`fix`) : reprise après un blocage. */
  rework?: { guidance?: string };
  /** Passage isolé (`run --isolated`, ADR amendement 15). */
  isolated?: boolean;
  /**
   * Point de départ de l'implémentation qui reprend une solution de précédent (amendement 14) : si les tests ne
   * passent pas avec elle, le code revient à ce commit et l'implémentation repart de zéro. Retiré aux tests verts.
   */
  reuseStart?: { sha: string; tests: TestEntry[] };
}

/** Demande de reprise issue d'une commande. */
export type ResumeRequest =
  | { kind: "retry"; from?: RetryPhase; guidance?: string }
  | { kind: "skip-ci" }
  | { kind: "skip-review" }
  | { kind: "fix"; guidance?: string };

/** Suivi des commandes lues, par ticket (hors de `TicketState` : le moteur réécrit l'état pendant le traitement). */
export interface CommandRecord {
  /** Dernier commentaire du ticket déjà lu. */
  cursor?: number;
  /** Dernier commentaire de la MR déjà lu. */
  mrCursor?: number;
  /** Options demandées avant la prise en charge, reprises à la création de l'état. */
  pending?: TicketOptions;
  /** `next` : instant de la demande (ms), les tickets prioritaires passent d'abord, par ordre de demande. */
  priority?: number;
}

export interface CommandStore {
  load(key: string): Promise<CommandRecord>;
  save(key: string, record: CommandRecord): Promise<void>;
  all(): Promise<Record<string, CommandRecord>>;
}

export interface DeliverySteps {
  /** MR décrite, assignée et passée en Ready (rebase et CI terminés). */
  mrReady?: boolean;
  /** Résumé produit par la rédaction de la MR (repris dans le commentaire de livraison). */
  summary?: string;
  boxesChecked?: boolean;
  statusSet?: boolean;
  commented?: boolean;
  worktreeRemoved?: boolean;
}

export interface StateStore {
  load(key: string): Promise<TicketState | null>;
  save(state: TicketState): Promise<void>;
  list(): Promise<TicketState[]>;
  remove(key: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Résumés de phase (entrée de la rétro)
// ---------------------------------------------------------------------------

export interface PhaseSummary {
  ticketKey: string;
  phase: AgentPhase | "ci" | "tests-local";
  iteration: number;
  startedAt: string;
  durationMs: number;
  outcome: "ok" | "retry" | "blocked" | "error";
  numTurns?: number;
  costUsd?: number;
  skillsLoaded?: string[];
  /** Faits saillants : tests en échec, findings, erreurs CI, etc. Texte court. */
  facts: string[];
}

export interface RunRecorder {
  recordPhase(summary: PhaseSummary): Promise<void>;
  readSummaries(ticketKey: string): Promise<PhaseSummary[]>;
}
