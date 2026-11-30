/** Choix du prochain ticket à traiter (ADR § 3) : reprise d'abord, puis file FIFO GitLab. */
import type { CommandStore, GitLabApi, QueuedIssue, StateStore, TicketState } from "../contracts.js";
import type { Config, ProjectConfig } from "../config/schema.js";
import { ticketKey } from "../config/paths.js";

export interface NextTicket {
  project: ProjectConfig;
  iid: number;
  source: "resume" | "queue";
}

export function isInProgress(state: TicketState): boolean {
  return state.phase !== "blocked" && state.phase !== "finalized";
}

/**
 * À reprendre : en cours et pas en pause, ou une demande de reprise posée par une commande (`/saver retry`,
 * `skip`, `fix`) même pour un ticket bloqué ou livré.
 */
export function isRunnable(state: TicketState): boolean {
  return state.resumeRequest !== undefined || (isInProgress(state) && state.pause === undefined);
}

/** États à reprendre des projets configurés, du plus ancien au plus récent. */
export async function inProgressStates(config: Config, store: StateStore): Promise<{ state: TicketState; project: ProjectConfig }[]> {
  const states = await store.list();
  return states
    .filter(isRunnable)
    .map((state) => ({ state, project: config.projects.find((p) => p.name === state.projectName) }))
    .filter((x): x is { state: TicketState; project: ProjectConfig } => x.project !== undefined)
    .sort((a, b) => a.state.updatedAt.localeCompare(b.state.updatedAt));
}

export async function queuedIssues(config: Config, gitlab: GitLabApi): Promise<QueuedIssue[]> {
  if (config.projects.length === 0) return [];
  return gitlab.listQueuedIssues(config.projects, config.triggerLabel);
}

/**
 * Prochain ticket : un état à reprendre (reprise après crash ou Ctrl+C, demande d'une commande) s'il y en a un,
 * sinon le premier ticket étiqueté de la file GitLab. Les tickets de `exclude` (clés `<projet>-<iid>`,
 * mis de côté après des échecs répétés) sont ignorés. Un ticket passé en tête par `/saver next` précède les
 * autres, dans l'ordre des demandes.
 */
export async function nextTicket(
  deps: { config: Config; gitlab: GitLabApi; store: StateStore; commandStore?: CommandStore },
  opts: { exclude?: ReadonlySet<string> } = {},
): Promise<NextTicket | null> {
  const excluded = (projectName: string, iid: number) => opts.exclude?.has(ticketKey(projectName, iid)) ?? false;
  const resumes = (await inProgressStates(deps.config, deps.store)).filter((r) => !excluded(r.project.name, r.state.iid));
  const records = deps.commandStore ? await deps.commandStore.all() : {};
  const prioritized = Object.values(records).some((r) => r.priority !== undefined);

  if (!prioritized) {
    const resume = resumes[0];
    if (resume) return { project: resume.project, iid: resume.state.iid, source: "resume" };
    const first = (await queuedIssues(deps.config, deps.gitlab)).find((q) => !excluded(q.project.name, q.iid));
    return first ? { project: first.project, iid: first.iid, source: "queue" } : null;
  }

  const candidates: NextTicket[] = [
    ...resumes.map((r): NextTicket => ({ project: r.project, iid: r.state.iid, source: "resume" })),
    ...(await queuedIssues(deps.config, deps.gitlab))
      .filter((q) => !excluded(q.project.name, q.iid))
      .map((q): NextTicket => ({ project: q.project, iid: q.iid, source: "queue" })),
  ];
  const priority = (c: NextTicket) => records[ticketKey(c.project.name, c.iid)]?.priority;
  const boosted = candidates.filter((c) => priority(c) !== undefined).sort((a, b) => (priority(a) ?? 0) - (priority(b) ?? 0));
  return boosted[0] ?? candidates[0] ?? null;
}
