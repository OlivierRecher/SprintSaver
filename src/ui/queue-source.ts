/** File d'attente GitLab pour l'interface : relue au plus toutes les `ttlMs`, en arrière-plan, jamais pendant une requête. */
import type { GitLabApi } from "../contracts.js";
import type { Config } from "../config/schema.js";
import { queuedIssues } from "../engine/queue.js";
import { errorMessage } from "../engine/util.js";
import type { QueueSnapshot, QueuedTicket } from "./snapshot.js";

export interface QueueSource {
  /** Dernière file connue ; lance une relecture si elle est périmée. */
  get(): QueueSnapshot;
  /** Relit la file tout de suite (après une commande `next` par exemple). */
  refresh(): Promise<void>;
}

export function issueUrl(gitlabUrl: string, projectPath: string, iid: number): string {
  return `${gitlabUrl.replace(/\/+$/, "")}/${projectPath}/-/issues/${iid}`;
}

export function createQueueSource(deps: { config: Config; gitlab: GitLabApi | null; ttlMs: number; now?: () => Date }): QueueSource {
  const now = deps.now ?? (() => new Date());
  let current: QueueSnapshot = deps.gitlab
    ? { status: "loading" }
    : { status: "error", message: "connexion GitLab indisponible", items: [] };
  let fetchedAtMs = 0;
  let inflight: Promise<void> | null = null;

  async function load(): Promise<void> {
    const gitlab = deps.gitlab;
    if (!gitlab) return;
    try {
      const issues = await queuedIssues(deps.config, gitlab);
      const items: QueuedTicket[] = issues.map((q) => ({
        project: q.project.name,
        iid: q.iid,
        title: q.title,
        webUrl: issueUrl(deps.config.gitlab.url, q.project.path, q.iid),
        labeledAt: q.labeledAt,
      }));
      current = { status: "ok", items, fetchedAt: now().toISOString() };
    } catch (err) {
      const previous = current.status === "loading" ? [] : current.items;
      current = {
        status: "error",
        message: errorMessage(err),
        items: previous,
        ...(current.status === "ok" ? { fetchedAt: current.fetchedAt } : {}),
      };
    } finally {
      fetchedAtMs = now().getTime();
    }
  }

  function refresh(): Promise<void> {
    if (!inflight) {
      inflight = load().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  return {
    get() {
      if (deps.gitlab && now().getTime() - fetchedAtMs >= deps.ttlMs) void refresh();
      return current;
    },
    refresh,
  };
}
