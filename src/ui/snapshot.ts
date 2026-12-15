/**
 * Instantané de l'interface de suivi : ce que la page affiche, assemblé à partir des fichiers de
 * `~/.sprintsaver/` (états, résumés de phase, curseurs des commandes, verrou, transcripts) et de la file
 * GitLab. Lecture seule.
 */
import type { CommandStore, PhaseSummary, RunRecorder, StateStore, TicketPhase, TicketState } from "../contracts.js";
import { TICKET_PHASES } from "../contracts.js";
import type { Config } from "../config/schema.js";
import { ticketKey } from "../config/paths.js";
import type { LockInfo } from "../state/lock.js";
import { STAGES } from "../domain/status-note.js";
import { isInProgress } from "../engine/queue.js";
import { phaseIndex, reachedPhase } from "../engine/resume.js";
import type { RetryPhase, TicketOptions } from "../domain/commands.js";
import { actionsFor, type UiAction } from "./actions.js";
import type { SessionInfo } from "./session.js";

/** Livraisons affichées. */
export const RECENT_DELIVERED = 6;

export type TicketStatus = "running" | "waiting" | "plan" | "paused" | "blocked" | "delivered";

export interface StageView {
  label: string;
  state: "done" | "current" | "blocked" | "paused" | "todo";
  /** Temps passé dans les sessions et commandes de l'étape (résumés de phase). */
  durationMs: number;
  /** Ce que l'étape a produit ou où en est sa boucle (« 5 critères, 4 testables », « review 1/3 »). */
  note?: string;
}

export interface PendingView {
  label: string;
  at: string;
  /** `watch` a lu le commentaire (curseur des commandes au-delà). */
  read: boolean;
}

export interface TicketView {
  key: string;
  project: string;
  iid: number;
  title: string;
  webUrl: string;
  mrUrl?: string;
  mrIid?: number;
  branch: string;
  /** Type tranché par l'analyse (bug ou feature). */
  type?: string;
  status: TicketStatus;
  /** Retouche d'une MR livrée (`fix`). */
  rework: boolean;
  /** Phase du moteur en cours d'exécution (ticket qui tourne). */
  runningPhase?: TicketPhase;
  stages: StageView[];
  counters: { testFix: number; review: number; ci: number };
  activeMs: number;
  costUsd: number;
  startedAt: string;
  updatedAt: string;
  blockedReason?: string;
  blockedDetail?: string;
  questions: string[];
  criteria: { total: number; testable: number; proven: number };
  /** Demande de reprise posée par une commande, pas encore consommée par le moteur. */
  resumeRequested?: string;
  options: string[];
  session?: SessionInfo;
  pending: PendingView[];
  actions: UiAction[];
}

export interface QueueItemView {
  key: string;
  project: string;
  iid: number;
  title: string;
  webUrl: string;
  labeledAt: string;
  priority: boolean;
  options: string[];
  pending: PendingView[];
  actions: UiAction[];
}

export type QueueView =
  | { status: "ok"; items: QueueItemView[]; fetchedAt: string }
  | { status: "error"; message: string; items: QueueItemView[]; fetchedAt?: string }
  | { status: "loading" };

export interface WatchView {
  running: boolean;
  /** « watch » ou « run projet#iid ». */
  command?: string;
  pid?: number;
  since?: string;
}

export interface Snapshot {
  generatedAt: string;
  watch: WatchView;
  limits: { testFix: number; review: number; ci: number };
  projects: string[];
  triggerLabel: string;
  /** Ticket qui tourne, puis ceux qui attendent leur reprise. */
  active: TicketView[];
  /** Ce qui attend l'utilisateur : blocages, plans à valider, pauses. */
  attention: TicketView[];
  queue: QueueView;
  delivered: TicketView[];
  /** Les actions sont-elles possibles (jeton glab utilisable et compte écouté par `watch`) ? */
  actions: { enabled: true; username: string } | { enabled: false; reason: string };
}

export interface QueuedTicket {
  project: string;
  iid: number;
  title: string;
  webUrl: string;
  labeledAt: string;
}

export type QueueSnapshot =
  | { status: "ok"; items: QueuedTicket[]; fetchedAt: string }
  | { status: "error"; message: string; items: QueuedTicket[]; fetchedAt?: string }
  | { status: "loading" };

/** Commande postée depuis l'interface, suivie jusqu'à sa lecture par `watch`. */
export interface PostedComment {
  key: string;
  noteId: number;
  label: string;
  at: string;
}

export interface SnapshotDeps {
  config: Config;
  store: StateStore;
  recorder: RunRecorder;
  commandStore: CommandStore;
  queue: () => QueueSnapshot;
  lock: () => LockInfo | null;
  session: (key: string) => Promise<SessionInfo | null>;
  posted: () => PostedComment[];
  actions: Snapshot["actions"];
  now?: () => Date;
}

/** Phase de résumé → étape visible. Les phases absentes (rétro, retouche) ne comptent dans aucune étape. */
const STAGE_OF_PHASE: Record<string, string> = {
  analyse: "Analyse",
  "write-tests": "Tests",
  implement: "Code",
  "test-fix": "Code",
  "tests-local": "Code",
  review: "Review",
  "review-fix": "Review",
  "verify-criteria": "Review",
  ci: "CI",
  "ci-fix": "CI",
  "rebase-fix": "Livraison",
  "mr-writeup": "Livraison",
  "ui-captures": "Livraison",
};

const RESUME_LABELS: Record<string, string> = {
  retry: "relance demandée",
  "skip-ci": "livraison sans CI demandée",
  "skip-review": "review sautée à la demande",
  fix: "retouche de la MR demandée",
};

const RETRY_LABELS: Record<RetryPhase, string> = {
  analyse: "l'analyse",
  tests: "les tests",
  code: "le code",
  review: "la review",
  ci: "la CI",
};

function optionLabels(o: TicketOptions | undefined): string[] {
  if (!o) return [];
  const out: string[] = [];
  if (o.plan) out.push("plan à valider");
  if (o.opus) out.push("Opus");
  if (o.noChrome) out.push("sans Chrome");
  if (o.budgetMin !== undefined)
    out.push(`budget ${o.budgetMin >= 60 && o.budgetMin % 60 === 0 ? `${o.budgetMin / 60} h` : `${o.budgetMin} min`}`);
  return out;
}

/** Note d'une étape, tirée de l'état : ce qu'elle a produit, ou le compteur de sa boucle. */
function stageNote(label: string, state: TicketState, limits: Config["limits"], done: boolean): string | undefined {
  const criteria = state.analysis?.criteria;
  switch (label) {
    case "Analyse": {
      if (!criteria) return undefined;
      // Espaces insécables : un nombre ne se sépare jamais de son nom (« 4 testables »).
      const testable = criteria.filter((c) => c.testable).length;
      return criteria.length === 0
        ? "aucun critère"
        : `${criteria.length}\u00a0critère${criteria.length > 1 ? "s" : ""}, ${testable}\u00a0testable${testable > 1 ? "s" : ""}`;
    }
    case "Tests":
      return state.tests.length > 0
        ? `${state.tests.length}\u00a0test${state.tests.length > 1 ? "s" : ""} écrit${state.tests.length > 1 ? "s" : ""}`
        : undefined;
    case "Code":
      return state.counters.testFix > 0 ? `correctifs ${state.counters.testFix}/${limits.testFix}` : done ? "tests verts" : undefined;
    case "Review":
      return state.counters.review > 0 || !done ? `review ${state.counters.review}/${limits.review}` : undefined;
    case "CI":
      return state.counters.ci > 0 || !done ? `CI ${state.counters.ci}/${limits.ci}` : "pipeline vert";
    case "Livraison":
      return done ? "MR prête à relire" : state.mrIid !== undefined ? `MR !${state.mrIid} en draft` : "MR à ouvrir";
    default:
      return undefined;
  }
}

function stagesOf(
  state: TicketState,
  status: TicketStatus,
  runningPhase: TicketPhase | undefined,
  summaries: PhaseSummary[],
  limits: Config["limits"],
): StageView[] {
  const reachedIdx = phaseIndex(reachedPhase(state));
  return STAGES.map((stage) => {
    const first = phaseIndex(stage.phases[0] as TicketPhase);
    const last = phaseIndex(stage.phases[stage.phases.length - 1] as TicketPhase);
    const mine = summaries.filter((s) => STAGE_OF_PHASE[s.phase] === stage.label);
    const durationMs = mine.reduce((sum, s) => sum + s.durationMs, 0);
    let st: StageView["state"] = "todo";
    if (state.rework || reachedIdx >= last) st = "done";
    else if (runningPhase && stage.phases.includes(runningPhase)) st = "current";
    else if (reachedIdx >= first - 1 && reachedIdx < last) {
      if (status === "blocked") st = "blocked";
      else if (status === "plan" || status === "paused") st = "paused";
      else if (status === "waiting") st = "current";
    }
    const note = stageNote(stage.label, state, limits, st === "done");
    return { label: stage.label, state: st, durationMs, ...(note ? { note } : {}) };
  });
}

function statusOf(state: TicketState, runningKey: string | undefined): TicketStatus {
  if (state.key === runningKey) return "running";
  if (state.phase === "blocked") return state.resumeRequest ? "waiting" : "blocked";
  if (state.phase === "finalized") return state.resumeRequest ? "waiting" : "delivered";
  if (state.pause) return state.pause.reason === "plan" ? "plan" : "paused";
  return "waiting";
}

/** Clé du ticket que le processus du verrou traite en ce moment, s'il y en a un. */
function runningKeyOf(lock: LockInfo | null, states: TicketState[], activity: Map<string, number>): string | undefined {
  if (!lock) return undefined;
  const run = /^run\s+([^#\s]+)#(\d+)/.exec(lock.command ?? "");
  if (run?.[1] && run[2]) return ticketKey(run[1], Number(run[2]));
  // `watch` traite un ticket à la fois : celui dont la dernière activité est la plus récente.
  const runnable = states.filter((s) => s.resumeRequest !== undefined || (isInProgress(s) && !s.pause));
  let best: { key: string; at: number } | undefined;
  for (const s of runnable) {
    const at = Math.max(Date.parse(s.updatedAt) || 0, activity.get(s.key) ?? 0);
    if (!best || at > best.at) best = { key: s.key, at };
  }
  return best?.key;
}

function pendingOf(key: string, posted: PostedComment[], cursor: number | undefined): PendingView[] {
  return posted.filter((p) => p.key === key).map((p) => ({ label: p.label, at: p.at, read: cursor !== undefined && cursor >= p.noteId }));
}

function splitReason(reason: string | undefined): { blockedReason?: string; blockedDetail?: string } {
  if (!reason) return {};
  const [first = "", ...rest] = reason.trim().split(/\r?\n/);
  const detail = rest.join("\n").trim();
  return { blockedReason: first.trim(), ...(detail ? { blockedDetail: detail } : {}) };
}

export async function buildSnapshot(deps: SnapshotDeps): Promise<Snapshot> {
  const now = deps.now?.() ?? new Date();
  const { config } = deps;
  const states = (await deps.store.list()).filter((s) => config.projects.some((p) => p.name === s.projectName));
  const records = await deps.commandStore.all();
  const lock = deps.lock();
  const posted = deps.posted();

  // Sessions des tickets non terminés : activité récente (choix du ticket qui tourne) et affichage en direct.
  const sessions = new Map<string, SessionInfo>();
  for (const s of states) {
    if (s.phase === "finalized" && !s.resumeRequest && !s.rework) continue;
    const info = await deps.session(s.key);
    if (info) sessions.set(s.key, info);
  }
  const activity = new Map([...sessions].map(([key, info]) => [key, Date.parse(info.lastAt) || 0]));
  const runningKey = runningKeyOf(lock, states, activity);

  const views: TicketView[] = [];
  for (const state of states) {
    const status = statusOf(state, runningKey);
    const runningPhase = status === "running" ? TICKET_PHASES[phaseIndex(reachedPhase(state)) + 1] : undefined;
    const summaries = (await deps.recorder.readSummaries(state.key)).filter((s) => s.startedAt >= state.startedAt);
    const criteria = state.analysis?.criteria ?? [];
    const session = sessions.get(state.key);
    // La session n'est « en cours » que si son résumé n'a pas encore été écrit.
    const live =
      status === "running" && session && !summaries.some((s) => s.phase === session.phase && s.iteration === session.iteration)
        ? session
        : undefined;
    const pending = pendingOf(state.key, posted, records[state.key]?.cursor);
    const request = state.resumeRequest;
    const resumeRequested = request
      ? request.kind === "retry" && request.from
        ? `relance depuis ${RETRY_LABELS[request.from]} demandée`
        : RESUME_LABELS[request.kind]
      : undefined;
    views.push({
      key: state.key,
      project: state.projectName,
      iid: state.iid,
      title: state.title,
      webUrl: state.webUrl,
      ...(state.mrUrl ? { mrUrl: state.mrUrl } : {}),
      ...(state.mrIid !== undefined ? { mrIid: state.mrIid } : {}),
      branch: state.branch,
      ...(state.analysis?.type ? { type: state.analysis.type } : {}),
      status,
      rework: state.rework !== undefined,
      ...(runningPhase ? { runningPhase } : {}),
      stages: stagesOf(state, status, runningPhase, summaries, config.limits),
      counters: state.counters,
      activeMs: state.activeMs ?? 0,
      costUsd: summaries.reduce((sum, s) => sum + (s.costUsd ?? 0), 0),
      startedAt: state.startedAt,
      updatedAt: state.updatedAt,
      ...splitReason(state.phase === "blocked" ? state.blockedReason : undefined),
      questions: state.phase === "blocked" && state.blockedNeedsInfo ? (state.analysis?.blockingQuestions ?? []) : [],
      criteria: {
        total: criteria.length,
        testable: criteria.filter((c) => c.testable).length,
        proven: state.proofs.filter((p) => p.proven).length,
      },
      ...(resumeRequested ? { resumeRequested } : {}),
      options: optionLabels(state.options),
      ...(live ? { session: live } : {}),
      pending,
      // Une commande postée pas encore lue : pas d'autre action, pour ne rien envoyer en double.
      actions: deps.actions.enabled && !pending.some((p) => !p.read) ? actionsFor(state, { running: status === "running", now }) : [],
    });
  }

  const byUpdateDesc = (a: TicketView, b: TicketView) => b.updatedAt.localeCompare(a.updatedAt);
  const active = views.filter((v) => v.status === "running" || v.status === "waiting");
  active.sort((a, b) => (a.status === "running" ? -1 : b.status === "running" ? 1 : byUpdateDesc(a, b)));
  const attention = views.filter((v) => v.status === "blocked" || v.status === "plan" || v.status === "paused").sort(byUpdateDesc);
  const delivered = views
    .filter((v) => v.status === "delivered")
    .sort(byUpdateDesc)
    .slice(0, RECENT_DELIVERED);

  return {
    generatedAt: now.toISOString(),
    watch: lock
      ? { running: true, pid: lock.pid, since: lock.startedAt, ...(lock.command ? { command: lock.command } : {}) }
      : { running: false },
    limits: { testFix: config.limits.testFix, review: config.limits.review, ci: config.limits.ci },
    projects: config.projects.map((p) => p.name),
    triggerLabel: config.triggerLabel,
    active,
    attention,
    queue: queueView(deps.queue(), states, records, posted, deps.actions.enabled, now),
    delivered,
    actions: deps.actions,
  };
}

function queueView(
  queue: QueueSnapshot,
  states: TicketState[],
  records: Record<string, { cursor?: number; priority?: number; pending?: TicketOptions }>,
  posted: PostedComment[],
  actionsEnabled: boolean,
  now: Date,
): QueueView {
  if (queue.status === "loading") return queue;
  const taken = new Set(states.map((s) => s.key));
  const items = queue.items
    .map((q) => ({ q, key: ticketKey(q.project, q.iid) }))
    .filter(({ key }) => !taken.has(key))
    .map(({ q, key }): QueueItemView & { priorityAt?: number } => {
      const record = records[key] ?? {};
      const priority = record.priority !== undefined;
      const pending = pendingOf(key, posted, record.cursor);
      return {
        key,
        project: q.project,
        iid: q.iid,
        title: q.title,
        webUrl: q.webUrl,
        labeledAt: q.labeledAt,
        priority,
        ...(priority ? { priorityAt: record.priority } : {}),
        options: optionLabels(record.pending),
        pending,
        actions:
          actionsEnabled && !pending.some((p) => !p.read)
            ? actionsFor(null, { running: false, queued: { priority, pending: record.pending }, now })
            : [],
      };
    });
  // Même ordre que le moteur : les tickets passés en tête d'abord (par ordre de demande), puis la file FIFO.
  const ordered = [
    ...items.filter((i) => i.priority).sort((a, b) => (a.priorityAt ?? 0) - (b.priorityAt ?? 0)),
    ...items.filter((i) => !i.priority),
  ].map(({ priorityAt: _p, ...item }) => item);
  return queue.status === "ok"
    ? { status: "ok", items: ordered, fetchedAt: queue.fetchedAt }
    : { status: "error", message: queue.message, items: ordered, ...(queue.fetchedAt ? { fetchedAt: queue.fetchedAt } : {}) };
}
