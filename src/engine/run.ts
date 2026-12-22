/**
 * Un passage du moteur sur un ticket (ADR § 7, § 8) : l'état, l'horloge du temps actif et les services que
 * partagent les étapes de `steps/`. Interne au moteur : les étapes lisent et modifient ses champs directement.
 *
 * `state.phase` désigne la dernière phase ATTEINTE. `execute` exécute les phases suivantes une à une (table
 * `STEPS`) et sauvegarde l'état après chacune (et à chaque incrément de compteur), ce qui permet de reprendre
 * après un crash ou un Ctrl+C.
 *
 * La durée maximale porte sur le temps actif cumulé (`activeMs`), pas sur le temps écoulé depuis le début :
 * les périodes où l'outil est arrêté ne comptent pas.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import {
  AgentRunError,
  TICKET_PHASES,
  type AgentRunRequest,
  type AgentRunResult,
  type AnalysisResult,
  type Extensions,
  type PhaseSummary,
  type TestEntry,
  type TicketEventName,
  type TicketPhase,
  type TicketState,
} from "../contracts.js";
import type { AgentPhase, Config, ProjectConfig, TicketType } from "../config/schema.js";
import { effortProfile, sessionSettings, type EffortLimits, type EffortProfile, type TicketEffort } from "../config/effort.js";
import { ticketKey } from "../config/paths.js";
import { log } from "../log.js";
import { statusNoteBody } from "../domain/status-note.js";
import { forgeTerms, type ForgeTerms } from "../domain/forge-terms.js";
import type * as P from "../phases/prompts.js";
import type { TicketProcessorDeps } from "./processor.js";
import { StopRequested, TicketBlocked, toBlockCause } from "./errors.js";
import { errorMessage, mergeTests, shortFact } from "./util.js";
import { block } from "./steps/block.js";
import { IMAGES_SUBDIR, prepare } from "./steps/prepare.js";
import { analyse } from "./steps/analyse.js";
import { writeTests } from "./steps/write-tests.js";
import { implement } from "./steps/implement.js";
import { ensureLocalTestsGreen } from "./steps/tests.js";
import { reviewLoop } from "./steps/review.js";
import { openMr } from "./steps/push.js";
import { ciLoop } from "./steps/ci.js";
import { deliver } from "./steps/deliver.js";
import { retro } from "./steps/retro.js";

type StepPhase = Exclude<TicketPhase, "blocked" | "picked">;

/** L'étape qui fait atteindre chaque phase, dans l'ordre de `TICKET_PHASES`. */
const STEPS: Record<StepPhase, (run: TicketRun) => Promise<void>> = {
  prepared: prepare,
  analysed: analyse,
  tests_written: writeTests,
  implemented: implement,
  tests_green: ensureLocalTestsGreen,
  reviewed: (run) => reviewLoop(run, "full"),
  pushed: openMr,
  ci_green: ciLoop,
  finalized: deliver,
};

export interface AgentOptions {
  ticketType?: TicketType;
  typeSkills?: TicketType[];
  worktreePath?: string;
  extraWritableRoots?: string[];
  extraSkills?: AgentRunRequest<unknown>["extraSkills"];
}

/** Sans plugin : aucune commande, aucun reviewer, aucun événement. */
const NO_EXTENSIONS: Extensions = { checks: () => [], reviewers: () => [], emit: async () => {} };

export class TicketRun {
  readonly key: string;
  readonly now: () => Date;
  private stateRef?: TicketState;
  private ticket?: P.TicketContext;
  private readonly iterations = new Map<string, number>();
  /** La branche a été réécrite par un rebase pendant ce passage : les pushes doivent être forcés. */
  rewritten = false;
  /** Dernier sha poussé par ce processus (évite les pushes redondants ; inconnu après une reprise). */
  lastPushedSha?: string;
  /** `run --accept-ci` : la CI de ce passage est acceptée sans pipeline vert. */
  acceptCi = false;
  isolated = false;
  /** Logs des jobs CI déjà lus (clé `projet:job`) : résumé de phase, ci-fix et blocage lisent le même. */
  readonly jobLogs = new Map<string, string>();
  /** Début du segment de temps actif pas encore compté dans `state.activeMs` (epoch ms). */
  private activeMark: number;

  constructor(
    readonly deps: TicketProcessorDeps,
    readonly project: ProjectConfig,
    readonly iid: number,
    readonly stopSignal?: AbortSignal,
    readonly abortNow?: AbortSignal,
  ) {
    this.key = ticketKey(project.name, iid);
    this.now = deps.now ?? (() => new Date());
    this.activeMark = this.now().getTime();
  }

  get state(): TicketState {
    if (!this.stateRef) throw new Error("état du ticket non initialisé");
    return this.stateRef;
  }

  get hasState(): boolean {
    return this.stateRef !== undefined;
  }

  /** Worktree du ticket. */
  get wt(): string {
    return this.state.worktreePath;
  }

  /**
   * Niveau d'effort du ticket et ce qu'il fixe (ADR, amendement 13) : modèles, étapes facultatives, plafonds.
   * Relu à chaque accès : une option posée entre deux passages s'applique au suivant.
   */
  get effort(): EffortProfile {
    return effortProfile(this.deps.config, this.project, this.stateRef?.options);
  }

  /** Plafonds effectifs : délais d'attente de la config, itérations et durée du niveau d'effort. */
  get limits(): Config["limits"] & EffortLimits {
    return { ...this.deps.config.limits, ...this.effort.limits };
  }

  /** `run --effort` : le niveau devient une option du ticket, gardée pour les passages suivants. */
  async setEffort(level: TicketEffort): Promise<void> {
    if (this.state.options?.effort === level) return;
    this.state.options = { ...this.state.options, effort: level };
    await this.save();
  }

  /** Vocabulaire de la forge dans les textes postés (MR ou PR). */
  get terms(): ForgeTerms {
    return forgeTerms(this.deps.config.forge.kind);
  }

  /** Apports des plugins (ADR, amendement 9). */
  get extensions(): Extensions {
    return this.deps.extensions ?? NO_EXTENSIONS;
  }

  /** Ticket déjà lu pendant ce passage, sans appel GitLab (commentaire de blocage). */
  get loadedTicket(): P.TicketContext | undefined {
    return this.ticket;
  }

  /** Reprend la numérotation des itérations là où les résumés déjà écrits l'ont laissée. */
  async init(): Promise<void> {
    try {
      for (const s of await this.deps.recorder.readSummaries(this.key)) {
        this.iterations.set(s.phase, Math.max(this.iterations.get(s.phase) ?? 0, s.iteration));
      }
    } catch (err) {
      log.debug({ err }, "Lecture des résumés de phase impossible");
    }
  }

  /** Reprend un état tel quel (reprise après interruption). */
  adopt(state: TicketState): void {
    this.stateRef = state;
  }

  /** Nouvel état pour ce passage : le temps actif repart de maintenant. */
  begin(state: TicketState): void {
    this.stateRef = state;
    this.activeMark = this.now().getTime();
  }

  // -------------------------------------------------------------------------
  // Boucle principale
  // -------------------------------------------------------------------------

  async execute(startPicking: boolean): Promise<TicketState> {
    try {
      if (startPicking) {
        this.checkDeadline();
        // Statut « en cours » (le label a été retiré à la prise en charge).
        await this.deps.gitlab.setStatus(this.project, this.iid, "inProgress");
        await this.save();
        await this.emit("ticket.picked");
      }
      const start = TICKET_PHASES.indexOf(this.state.phase as (typeof TICKET_PHASES)[number]);
      for (const phase of TICKET_PHASES.slice(start + 1)) {
        if (phase === "picked") continue;
        if (this.stopSignal?.aborted) {
          log.warn({ ticket: this.key, phase: this.state.phase }, `Arrêt demandé : ${this.key} reprendra après « ${this.state.phase} »`);
          return this.state;
        }
        this.checkDeadline();
        log.info({ ticket: this.key, phase }, `${this.key} → ${phase}`);
        await this.refreshStatusNote(phase);
        await STEPS[phase](this);
        this.state.phase = phase;
        await this.save();
        if (this.state.pause) {
          log.info({ ticket: this.key, phase, reason: this.state.pause.reason }, `${this.key} en pause après « ${phase} »`);
          await this.refreshStatusNote();
          return this.state;
        }
      }
      log.info({ ticket: this.key, mr: this.state.mrUrl }, `${this.key} livré : ${this.state.mrUrl ?? ""}`);
      await this.refreshStatusNote();
      await this.emit("ticket.delivered");
    } catch (err) {
      if ((await this.handleFailure(err)) === "stopped") return this.state;
    }
    await retro(this);
    return this.state;
  }

  /**
   * Erreur d'une étape : arrêt demandé (état conservé, reprise plus tard) ou blocage du ticket.
   * Renvoie `stopped` si le ticket n'est pas bloqué.
   */
  async handleFailure(err: unknown): Promise<"stopped" | "blocked"> {
    if (err instanceof AgentRunError && err.reason === "aborted") {
      await this.abortRebaseQuietly();
      log.warn(
        { ticket: this.key, phase: this.state.phase },
        `Session ${err.phase} interrompue : ${this.key} reprendra après « ${this.state.phase} »`,
      );
      return "stopped";
    }
    // Après une demande d'arrêt, une erreur technique vient très probablement du Ctrl+C reçu par une
    // commande enfant : on conserve l'état pour reprise plutôt que de bloquer le ticket.
    if (err instanceof StopRequested || (this.stopSignal?.aborted && !(err instanceof TicketBlocked))) {
      await this.abortRebaseQuietly();
      log.warn(
        { ticket: this.key, phase: this.state.phase, err: errorMessage(err) },
        `Arrêt demandé : ${this.key} reprendra après « ${this.state.phase} » (${errorMessage(err)})`,
      );
      return "stopped";
    }
    await block(this, toBlockCause(err));
    return "blocked";
  }

  /** Annule un rebase resté en cours dans le worktree (sans effet s'il n'y en a pas), sans lever. */
  async abortRebaseQuietly(): Promise<void> {
    if (!this.stateRef || !existsSync(this.wt)) return;
    try {
      await this.deps.git.rebaseAbort(this.wt);
    } catch (err) {
      log.error({ err, ticket: this.key }, `Annulation du rebase en cours impossible (${errorMessage(err)})`);
    }
  }

  /** Événement transmis aux commandes `events` des plugins. Ne lève jamais. */
  async emit(event: TicketEventName, extra: { reason?: string } = {}): Promise<void> {
    const st = this.state;
    try {
      await this.extensions.emit({
        event,
        project: this.project.name,
        iid: this.iid,
        title: st.title,
        issueUrl: st.webUrl,
        branch: st.branch,
        ...(st.mrUrl ? { mrUrl: st.mrUrl } : {}),
        ...extra,
      });
    } catch (err) {
      log.warn({ err, ticket: this.key, event }, `Événement « ${event} » non transmis aux plugins`);
    }
  }

  // -------------------------------------------------------------------------
  // État et temps actif
  // -------------------------------------------------------------------------

  async save(): Promise<void> {
    this.accountActiveTime();
    this.state.updatedAt = this.now().toISOString();
    await this.deps.store.save(this.state);
  }

  /** Ajoute à `activeMs` le temps écoulé depuis le début du segment courant (ce processus). */
  private accountActiveTime(): void {
    const t = this.now().getTime();
    this.state.activeMs = (this.state.activeMs ?? 0) + Math.max(0, t - this.activeMark);
    this.activeMark = t;
  }

  private activeMs(): number {
    return (this.state.activeMs ?? 0) + Math.max(0, this.now().getTime() - this.activeMark);
  }

  checkDeadline(): void {
    const activeMs = this.activeMs();
    const maxMin = this.state.options?.budgetMin ?? this.limits.maxDurationMin;
    if (activeMs > maxMin * 60_000) {
      throw new TicketBlocked({
        kind: "generic",
        limit: true,
        reason: `durée maximale atteinte (${maxMin} min)`,
        details: [`Dernière phase atteinte : ${this.state.phase}`, `Temps de traitement cumulé : ${Math.round(activeMs / 60_000)} min`],
      });
    }
  }

  // -------------------------------------------------------------------------
  // Ticket et analyse
  // -------------------------------------------------------------------------

  analysis(): AnalysisResult {
    const a = this.state.analysis;
    if (!a) throw new Error("analyse absente de l'état du ticket");
    return a;
  }

  private ticketType(): TicketType {
    return this.state.analysis?.type ?? "feature";
  }

  /** Ticket relu sur GitLab une fois par passage (ADR § 4 : ticket gelé pendant le traitement). */
  async ticketContext(): Promise<P.TicketContext> {
    if (!this.ticket) {
      const { gitlab } = this.deps;
      const [issue, notes, linked] = await Promise.all([
        gitlab.getIssue(this.project.id, this.iid),
        gitlab.getIssueNotes(this.project.id, this.iid),
        gitlab.getLinkedIssues(this.project.id, this.iid),
      ]);
      let imagePaths: string[] = [];
      try {
        imagePaths = (await readdir(join(this.wt, IMAGES_SUBDIR))).sort().map((f) => join(IMAGES_SUBDIR, f));
      } catch {
        imagePaths = [];
      }
      this.ticket = {
        issue,
        notes,
        linked,
        imagePaths,
        imagesFailed: this.state.imagesFailed,
        guidance: this.state.guidance,
        repo: {
          branch: this.state.branch,
          defaultBranch: this.project.defaultBranch,
          testCommand: this.project.testCommand,
          buildCommand: this.project.buildCommand,
          testMode: this.project.testMode,
        },
      };
    }
    return this.ticket;
  }

  /** Tests ajustés par une phase de correction : enregistrés, et preuves des critères à refaire. */
  adoptAdjustedTests(adjusted: TestEntry[]): void {
    this.state.tests = mergeTests(this.state.tests, adjusted);
    if (adjusted.length > 0) this.state.proofsStale = true;
  }

  // -------------------------------------------------------------------------
  // Commentaire de statut
  // -------------------------------------------------------------------------

  /** Commentaire de statut du ticket, créé une fois puis mis à jour en place. Ne bloque jamais le traitement. */
  async refreshStatusNote(running?: TicketPhase): Promise<void> {
    const { gitlab } = this.deps;
    const body = statusNoteBody({
      state: this.state,
      running,
      rework: this.state.rework !== undefined,
      limits: this.limits,
      effort: this.effort.level,
      terms: this.terms,
    });
    try {
      const id = this.state.statusNoteId;
      if (id !== undefined) {
        try {
          await gitlab.updateNote(this.project.id, this.iid, id, body);
          return;
        } catch (err) {
          log.debug({ err, ticket: this.key }, "Mise à jour du commentaire de statut impossible : il est recréé");
        }
      }
      this.state.statusNoteId = await gitlab.postNote(this.project.id, this.iid, body);
      await this.save();
    } catch (err) {
      log.warn({ err, ticket: this.key }, `Commentaire de statut impossible (${errorMessage(err)})`);
    }
  }

  // -------------------------------------------------------------------------
  // Commits, résumés de phase, sessions agent
  // -------------------------------------------------------------------------

  async commit(message: string): Promise<string | null> {
    const sha = await this.deps.git.commitAll(this.wt, message);
    if (sha) log.info({ ticket: this.key, sha: sha.slice(0, 8) }, `Commit : ${message}`);
    else log.info({ ticket: this.key }, `Rien à commiter pour « ${message} »`);
    return sha;
  }

  nextIteration(phase: string): number {
    const n = (this.iterations.get(phase) ?? 0) + 1;
    this.iterations.set(phase, n);
    return n;
  }

  async record(summary: Omit<PhaseSummary, "ticketKey">): Promise<void> {
    try {
      await this.deps.recorder.recordPhase({ ticketKey: this.key, ...summary });
    } catch (err) {
      log.warn({ err, ticket: this.key }, "Écriture du résumé de phase impossible");
    }
  }

  /** Lance la session d'une phase et enregistre son résumé (faits tirés de la sortie, ou erreur). */
  async runAgent<T>(
    phase: AgentPhase,
    schema: z.ZodType<T>,
    bundle: P.PromptBundle,
    facts: (output: T) => string[],
    opts: AgentOptions = {},
  ): Promise<AgentRunResult<T>> {
    const iteration = this.nextIteration(phase);
    const startedAt = this.now();
    const t0 = Date.now();
    try {
      const res = await this.deps.agent.run({
        phase,
        ticketType: opts.ticketType ?? this.ticketType(),
        project: this.project,
        ticketKey: this.key,
        worktreePath: opts.worktreePath ?? this.wt,
        prompt: bundle.prompt,
        context: bundle.context === "" ? undefined : bundle.context,
        outputSchema: schema,
        iteration,
        typeSkills: opts.typeSkills,
        extraWritableRoots: opts.extraWritableRoots,
        extraSkills: opts.extraSkills,
        abortSignal: this.abortNow,
        session: sessionSettings(this.deps.config, this.effort, phase, this.state.options),
      });
      await this.record({
        phase,
        iteration,
        startedAt: startedAt.toISOString(),
        durationMs: res.durationMs,
        outcome: "ok",
        numTurns: res.numTurns,
        costUsd: res.costUsd,
        skillsLoaded: res.skillsLoaded,
        facts: facts(res.output),
      });
      return res;
    } catch (err) {
      await this.record({
        phase,
        iteration,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - t0,
        outcome: "error",
        facts: [shortFact(err instanceof AgentRunError ? `${err.reason} : ${err.message}` : errorMessage(err), 400)],
      });
      throw err;
    }
  }
}
