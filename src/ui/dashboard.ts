/**
 * Interface de suivi (ADR, amendement 11) : assemble l'instantané, le rendu et les actions derrière les routes du
 * serveur. Ne dépend que des contrats : les tests branchent les doubles en mémoire.
 */
import type { CommandStore, GitLabApi, PhaseSummary, RunRecorder, StateStore, TicketState } from "../contracts.js";
import type { Config } from "../config/schema.js";
import type { LockInfo } from "../state/lock.js";
import { ActionError, RETRY_PHASE_LABELS, commentBody } from "./actions.js";
import type { QueueSource } from "./queue-source.js";
import { renderMain, renderPage, renderTicketPage } from "./render.js";
import { errorMessage } from "../engine/util.js";
import type { ActionRequest, UiHandlers } from "./server.js";
import type { SessionInfo } from "./session.js";
import { type PostedComment, type Snapshot, buildSnapshot } from "./snapshot.js";

export interface DashboardDeps {
  config: Config;
  store: StateStore;
  recorder: RunRecorder;
  commandStore: CommandStore;
  /** Connexion GitLab (null si glab n'est pas utilisable) : sert à poster les actions. */
  gitlab: GitLabApi | null;
  queue: QueueSource;
  lock: () => LockInfo | null;
  session: (key: string) => Promise<SessionInfo | null>;
  /** Rétro du ticket (`retro.md`), si elle existe. */
  retro: (key: string) => Promise<string | null>;
  /** Les actions sont-elles possibles, et sinon pourquoi. */
  actionsStatus: () => Promise<Snapshot["actions"]>;
  /** Jeton de la page, exigé par le serveur pour envoyer une action. */
  token: string;
  now?: () => Date;
}

export interface TicketDetail {
  state: TicketState;
  summaries: PhaseSummary[];
  retro: string | null;
}

/** Durée pendant laquelle une action envoyée reste affichée sur sa ligne. */
const POSTED_TTL_MS = 30 * 60_000;

export function createDashboard(deps: DashboardDeps): UiHandlers & { snapshot(): Promise<Snapshot> } {
  const now = deps.now ?? (() => new Date());
  let posted: PostedComment[] = [];

  async function snapshot(): Promise<Snapshot> {
    const cutoff = now().getTime() - POSTED_TTL_MS;
    posted = posted.filter((p) => Date.parse(p.at) >= cutoff);
    return buildSnapshot({
      config: deps.config,
      store: deps.store,
      recorder: deps.recorder,
      commandStore: deps.commandStore,
      queue: () => deps.queue.get(),
      lock: deps.lock,
      session: deps.session,
      posted: () => posted,
      actions: await deps.actionsStatus(),
      now,
    });
  }

  async function act(req: ActionRequest): Promise<{ label: string }> {
    const status = await deps.actionsStatus();
    if (!status.enabled) throw new ActionError(status.reason);
    const gitlab = deps.gitlab;
    if (!gitlab) throw new ActionError("Connexion GitLab indisponible.");
    const snap = await snapshot();
    const view =
      [...snap.active, ...snap.attention, ...snap.delivered].find((t) => t.key === req.key) ??
      (snap.queue.status === "loading" ? undefined : snap.queue.items.find((q) => q.key === req.key));
    if (!view) throw new ActionError("Ce ticket n'est plus affiché : la page va se mettre à jour.");
    if (view.pending.some((p) => !p.read)) {
      throw new ActionError("Une commande attend déjà la lecture de watch sur ce ticket : la page se mettra à jour quand elle sera lue.");
    }
    const action = view.actions.find((a) => a.id === req.action);
    if (!action) throw new ActionError("Cette action n'est plus possible dans l'état actuel du ticket : la page va se mettre à jour.");
    const project = deps.config.projects.find((p) => p.name === view.project);
    if (!project) throw new ActionError(`Projet « ${view.project} » absent de la config.`);
    const body = commentBody(action, req);
    const noteId = await gitlab.postNote(project.id, view.iid, body);
    const phase = action.phases?.find((p) => p === req.phase);
    const label = phase ? `${action.label} : ${RETRY_PHASE_LABELS[phase]}` : action.label;
    posted = [...posted, { key: view.key, noteId, label, at: now().toISOString() }].slice(-50);
    if (action.id === "next" || action.id === "plan") void deps.queue.refresh();
    return { label };
  }

  async function detail(key: string): Promise<TicketDetail | null> {
    const state = await deps.store.load(key).catch(() => null);
    if (!state) return null;
    const summaries = (await deps.recorder.readSummaries(key)).filter((s) => s.startedAt >= state.startedAt);
    return { state, summaries, retro: await deps.retro(key) };
  }

  return {
    snapshot,
    async page() {
      return renderPage(await snapshot(), { token: deps.token });
    },
    async main() {
      return renderMain(await snapshot());
    },
    async ticket(key) {
      const d = await detail(key);
      if (!d) return null;
      const snap = await snapshot();
      return renderTicketPage(snap, d, { token: deps.token });
    },
    act,
  };
}

/**
 * Les actions sont-elles possibles ? Elles postent un commentaire avec le compte de la connexion glab : il faut
 * que `watch` écoute ce compte (l'utilisateur de l'outil ou `commands.allowedUsers`). Un succès est retenu ;
 * un échec (réseau, glab déconnecté) est revérifié au bout d'une minute.
 */
export function createActionsStatus(deps: {
  config: Config;
  gitlab: GitLabApi | null;
  now?: () => Date;
}): () => Promise<Snapshot["actions"]> {
  const now = deps.now ?? (() => new Date());
  let cached: { value: Snapshot["actions"]; at: number } | null = null;
  return async () => {
    if (cached && (cached.value.enabled || now().getTime() - cached.at < 60_000)) return cached.value;
    const value = await compute();
    cached = { value, at: now().getTime() };
    return value;
  };

  async function compute(): Promise<Snapshot["actions"]> {
    const { config, gitlab } = deps;
    if (!config.commands.enabled) return { enabled: false, reason: "Les commandes /saver sont coupées dans la config (commands.enabled)." };
    if (!gitlab) return { enabled: false, reason: "Connexion GitLab indisponible." };
    let username: string;
    try {
      username = (await gitlab.currentUser()).username;
    } catch (err) {
      return {
        enabled: false,
        reason: `Compte GitLab de la connexion glab illisible (${errorMessage(err).slice(0, 160)}). Avec un jeton de projet, les commandes se postent depuis GitLab.`,
      };
    }
    const allowed = [config.gitlab.username, ...config.commands.allowedUsers].map((u) => u.toLowerCase());
    if (!allowed.includes(username.toLowerCase())) {
      return {
        enabled: false,
        reason: `Les commentaires partiraient du compte « ${username} », que watch n'écoute pas : ajoute-le à commands.allowedUsers.`,
      };
    }
    return { enabled: true, username };
  }
}
