/**
 * Implémentation GitHub du port de la forge (`GitLabApi`, src/contracts.ts ; ADR, amendement 12), sur le client
 * REST/GraphQL maison (rest.ts). Le vocabulaire du port est celui de GitLab : un ticket est une issue, une MR une
 * pull request (`iid` = numéro), un pipeline l'ensemble des runs GitHub Actions d'un commit (actions.ts).
 *
 * Correspondances notables :
 * - **Statuts** : labels seulement (GitHub n'a pas de statut natif d'issue en dehors des Projects).
 * - **Brouillon** : PR draft. Un dépôt qui les refuse (dépôt privé d'un compte gratuit) reçoit une PR ordinaire au
 *   titre préfixé « Draft: », retiré au passage en Ready.
 * - **Fils de discussion** : fils de review de la PR (commentaires sur le diff), résolus par GraphQL.
 * - **Commentaires de MR** : conversation de la PR (commentaires d'issue de la PR).
 * - **Réactions** : les huit réactions GitHub (voir `reactionFor`).
 * - **Images du ticket** : sources du HTML rendu par GitHub (URL signées des pièces jointes d'un dépôt privé).
 * - **Téléversement** (captures) : GitHub n'a pas d'API de pièces jointes. Les images sont commitées par l'orchestrateur
 *   sur une branche orpheline `sprintsaver/captures` (API Git Data, aucune CI déclenchée : la branche n'a pas de
 *   workflow) et liées par leur adresse épinglée au commit.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Config, ProjectConfig, StatusRole } from "../config/schema.js";
import type {
  GitLabApi,
  GitLabUser,
  Issue,
  IssueSummary,
  Job,
  MrPatch,
  MrRef,
  MrSummary,
  MrThread,
  Note,
  NoteTarget,
  Pipeline,
  PipelineOutcome,
  QueuedIssue,
} from "../contracts.js";
import type { TokenProvider } from "../forge/auth.js";
import type { HttpDeps } from "../forge/http.js";
import { log } from "../log.js";
import { head } from "../gitlab/util.js";
import { GitHubActions } from "./actions.js";
import { ghHost, ghToken } from "./gh-auth.js";
import { GitHubHttpError, GitHubRest, nextLink } from "./rest.js";
import { htmlImageSources, imageFileName, isInstanceImageHost, markdownImageUrls, reactionFor, stripGitHubDraftPrefix } from "./util.js";

// ---------------------------------------------------------------------------
// Formes REST (sous-ensemble utile)
// ---------------------------------------------------------------------------

interface RawUser {
  id: number;
  login: string;
  name?: string | null;
}

interface RawIssue {
  number: number;
  title: string;
  state: string;
  html_url: string;
  labels: (string | { name?: string | null })[];
  body?: string | null;
  body_html?: string | null;
  type?: { name?: string | null } | null;
  user?: { login: string } | null;
  created_at: string;
  pull_request?: unknown;
}

interface RawComment {
  id: number;
  body?: string | null;
  body_html?: string | null;
  user?: { login: string } | null;
  created_at: string;
}

interface RawPull {
  number: number;
  html_url: string;
  title: string;
  state: string;
  draft?: boolean;
  node_id: string;
  merged_at?: string | null;
}

interface RawEvent {
  id: number;
  event: string;
  created_at: string;
  label?: { name?: string | null } | null;
}

interface RawRepo {
  id: number;
  full_name: string;
}

interface RawRef {
  object: { sha: string };
}

export const DEFAULT_DIFF_CHARS = 60_000;
/** Branche orpheline où l'orchestrateur range les captures (GitHub n'a pas d'API de pièces jointes). */
export const CAPTURES_BRANCH = "sprintsaver/captures";
const ROLES: StatusRole[] = ["inProgress", "inReview", "blocked"];

export interface DownloadImagesResult {
  saved: string[];
  failed: { url: string; status?: number }[];
}

function labelNames(labels: RawIssue["labels"]): string[] {
  return labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter((l) => l !== "");
}

function toSummary(projectId: number, r: RawIssue): IssueSummary {
  return {
    projectId,
    iid: r.number,
    title: r.title,
    state: r.state === "closed" ? "closed" : "opened",
    webUrl: r.html_url,
    labels: labelNames(r.labels ?? []),
  };
}

function toIssue(projectId: number, r: RawIssue): Issue {
  return {
    ...toSummary(projectId, r),
    description: r.body ?? "",
    issueType: (r.type?.name ?? "issue").toLowerCase(),
    authorUsername: r.user?.login ?? "",
    createdAt: r.created_at,
  };
}

function toNote(c: RawComment): Note {
  return { id: c.id, authorUsername: c.user?.login ?? "", body: c.body ?? "", createdAt: c.created_at };
}

function isStatus(err: unknown, ...statuses: number[]): boolean {
  return err instanceof GitHubHttpError && statuses.includes(err.status);
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Client GitHub. Par défaut, le jeton est celui de la connexion gh pour l'hôte configuré (ADR, amendement 12) :
 * aucun jeton n'est stocké par SprintSaver.
 */
export function createGitHubApi(
  config: Config,
  deps: HttpDeps = {},
  token: string | TokenProvider = ghToken(ghHost(config.forge.url)),
): GitHubApiImpl {
  return new GitHubApiImpl(new GitHubRest(config.forge.url, token, deps), config.projects);
}

export class GitHubApiImpl implements GitLabApi {
  private readonly repos = new Map<number, string>();
  /** Rendu HTML des textes lus (description, commentaires) : les images d'un dépôt privé y ont une URL signée. */
  private readonly renderedHtml = new Map<string, string>();
  readonly actions: GitHubActions;

  constructor(
    readonly rest: GitHubRest,
    projects: Pick<ProjectConfig, "id" | "path">[] = [],
  ) {
    for (const p of projects) this.repos.set(p.id, p.path);
    this.actions = new GitHubActions(rest, (id) => this.repo(id));
  }

  /** `owner/repo` d'un id de dépôt : celui de la config, sinon lu une fois (`GET /repositories/:id`). */
  async repo(projectId: number): Promise<string> {
    const known = this.repos.get(projectId);
    if (known) return known;
    const r = await this.rest.get<RawRepo>(`/repositories/${projectId}`);
    this.repos.set(projectId, r.full_name);
    return r.full_name;
  }

  private remember(body: string | null | undefined, html: string | null | undefined): void {
    if (body && html) this.renderedHtml.set(body, html);
  }

  async currentUser(): Promise<GitLabUser> {
    const u = await this.rest.get<RawUser>("/user");
    return { id: u.id, username: u.login, name: u.name || u.login };
  }

  async listQueuedIssues(projects: ProjectConfig[], label: string): Promise<QueuedIssue[]> {
    const queued: (QueuedIssue & { projectId: number })[] = [];
    for (const project of projects) {
      let issues: RawIssue[];
      let repo: string;
      try {
        repo = await this.repo(project.id);
        issues = (
          await this.rest.paginate<RawIssue>(
            `/repos/${repo}/issues`,
            { state: "open", labels: label, sort: "created", direction: "asc" },
            10,
          )
        ).filter((i) => i.pull_request === undefined);
      } catch (err) {
        log.warn({ project: project.name, err: errMsg(err) }, "Impossible de lister les tickets du projet");
        continue;
      }
      for (const issue of issues) {
        let labeledAt = issue.created_at;
        try {
          const events = await this.rest.paginate<RawEvent>(`/repos/${repo}/issues/${issue.number}/events`, {}, 5);
          const last = events
            .filter((e) => e.event === "labeled" && e.label?.name === label)
            .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
            .at(-1);
          if (last) labeledAt = last.created_at;
        } catch (err) {
          log.warn({ project: project.name, iid: issue.number, err: errMsg(err) }, "Date d'étiquetage inconnue");
        }
        queued.push({ project, projectId: project.id, iid: issue.number, title: issue.title, labeledAt });
      }
    }
    queued.sort((a, b) => Date.parse(a.labeledAt) - Date.parse(b.labeledAt) || a.projectId - b.projectId || a.iid - b.iid);
    return queued.map(({ project, iid, title, labeledAt }) => ({ project, iid, title, labeledAt }));
  }

  async getIssue(projectId: number, iid: number): Promise<Issue> {
    const repo = await this.repo(projectId);
    const res = await this.rest.raw("GET", `/repos/${repo}/issues/${iid}`, { headers: { Accept: "application/vnd.github.full+json" } });
    const raw = (await res.json()) as RawIssue;
    this.remember(raw.body, raw.body_html);
    return toIssue(projectId, raw);
  }

  private async comments(repo: string, iid: number): Promise<Note[]> {
    const raw: RawComment[] = [];
    let url: string | null = `${this.rest.apiUrl}/repos/${repo}/issues/${iid}/comments?per_page=100`;
    for (let i = 0; url && i < 20; i++) {
      const res = await this.rest.raw(
        "GET",
        `/repos/${repo}/issues/${iid}/comments`,
        { headers: { Accept: "application/vnd.github.full+json" } },
        url,
      );
      raw.push(...((await res.json()) as RawComment[]));
      url = nextLink(res.headers.get("link"));
    }
    for (const c of raw) this.remember(c.body, c.body_html);
    return raw.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id).map(toNote);
  }

  async getIssueNotes(projectId: number, iid: number): Promise<Note[]> {
    return this.comments(await this.repo(projectId), iid);
  }

  /** Issue parente et sous-issues (un niveau). [] si l'instance ne les connaît pas. */
  async getLinkedIssues(projectId: number, iid: number): Promise<Issue[]> {
    const repo = await this.repo(projectId);
    const [owner, name] = repo.split("/");
    type Node = {
      number: number;
      title: string;
      state: string;
      url: string;
      body: string;
      createdAt: string;
      author?: { login: string } | null;
      repository?: { nameWithOwner: string } | null;
    };
    const fields = "number title state url body createdAt author { login } repository { nameWithOwner }";
    try {
      const data = await this.rest.graphql<{
        repository: { issue: { parent?: Node | null; subIssues?: { nodes: Node[] } | null } | null } | null;
      }>(
        `query SprintSaverLinked($owner: String!, $name: String!, $number: Int!) {
          repository(owner: $owner, name: $name) {
            issue(number: $number) {
              parent { ${fields} }
              subIssues(first: 20) { nodes { ${fields} } }
            }
          }
        }`,
        { owner, name, number: iid },
      );
      const issue = data.repository?.issue;
      const nodes = [...(issue?.parent ? [issue.parent] : []), ...(issue?.subIssues?.nodes ?? [])];
      return nodes.map((n) => ({
        projectId: n.repository?.nameWithOwner === repo ? projectId : 0,
        iid: n.number,
        title: n.title,
        state: n.state === "CLOSED" ? "closed" : "opened",
        webUrl: n.url,
        labels: [],
        description: n.body ?? "",
        issueType: "issue",
        authorUsername: n.author?.login ?? "",
        createdAt: n.createdAt,
      }));
    } catch (err) {
      log.debug({ repo, iid, err: errMsg(err) }, "Issues liées illisibles");
      return [];
    }
  }

  async downloadImages(project: ProjectConfig, texts: string[], destDir: string): Promise<string[]> {
    return (await this.downloadImagesDetailed(project, texts, destDir)).saved;
  }

  /**
   * Images des textes donnés. Les sources viennent du HTML rendu par GitHub (gardé à la lecture du ticket, sinon
   * `POST /markdown`) : une pièce jointe d'un dépôt privé y a une URL signée de courte durée. Le jeton n'est envoyé
   * qu'aux hôtes de GitHub. Chaque échec est journalisé et renvoyé dans `failed`.
   */
  async downloadImagesDetailed(project: ProjectConfig, texts: string[], destDir: string): Promise<DownloadImagesResult> {
    const result: DownloadImagesResult = { saved: [], failed: [] };
    const urls = new Set<string>();
    for (const text of texts) {
      if (!/!\[|<img/i.test(text)) continue;
      let html = this.renderedHtml.get(text);
      if (html === undefined) {
        try {
          html = await this.renderMarkdown(project, text);
        } catch (err) {
          log.debug({ project: project.name, err: errMsg(err) }, "Rendu markdown impossible : URL brutes");
        }
      }
      for (const u of html !== undefined ? htmlImageSources(html) : markdownImageUrls(text)) urls.add(u);
    }
    if (urls.size === 0) return result;
    await mkdir(destDir, { recursive: true });
    for (const url of urls) {
      try {
        const res = await this.fetchImage(url);
        const type = res.headers.get("content-type");
        if (type && !type.startsWith("image/")) throw new GitHubHttpError(`contenu non image (${type})`, "GET", url, 0);
        const file = join(destDir, imageFileName(url, type));
        await writeFile(file, new Uint8Array(await res.arrayBuffer()));
        result.saved.push(file);
      } catch (err) {
        const status = err instanceof GitHubHttpError && err.status > 0 ? err.status : undefined;
        const shown = url.replace(/\?.*$/, "");
        log.warn({ project: project.name, image: shown, status, err: errMsg(err) }, "Image non téléchargée");
        result.failed.push(status === undefined ? { url: shown } : { url: shown, status });
      }
    }
    return result;
  }

  private async renderMarkdown(project: ProjectConfig, text: string): Promise<string> {
    const res = await this.rest.raw("POST", "/markdown", {
      body: { text, mode: "gfm", context: await this.repo(project.id) },
      headers: { Accept: "text/html" },
    });
    return res.text();
  }

  private async fetchImage(url: string): Promise<Response> {
    const trusted = isInstanceImageHost(this.rest.webUrl, new URL(url).host);
    // URL signée (jwt) : aucun jeton nécessaire. Hôte de GitHub : le jeton donne accès aux images d'un dépôt privé.
    if (trusted && !/[?&]jwt=/.test(url)) return this.rest.raw("GET", "/image", { headers: { Accept: "image/*" } }, url);
    const res = await this.rest.fetchFn(url, { headers: { Accept: "image/*" } });
    if (!res.ok) throw new GitHubHttpError(`GitHub GET image → HTTP ${res.status}`, "GET", url, res.status);
    return res;
  }

  async addLabel(projectId: number, iid: number, label: string): Promise<void> {
    await this.rest.post(`/repos/${await this.repo(projectId)}/issues/${iid}/labels`, { labels: [label] });
  }

  async removeLabel(projectId: number, iid: number, label: string): Promise<void> {
    try {
      await this.rest.delete(`/repos/${await this.repo(projectId)}/issues/${iid}/labels/${encodeURIComponent(label)}`);
    } catch (err) {
      if (isStatus(err, 404)) return; // label absent du ticket
      throw err;
    }
  }

  async updateIssueDescription(projectId: number, iid: number, description: string): Promise<void> {
    await this.rest.patch(`/repos/${await this.repo(projectId)}/issues/${iid}`, { body: description });
  }

  async comment(projectId: number, iid: number, body: string): Promise<void> {
    await this.postNote(projectId, iid, body);
  }

  async postNote(projectId: number, iid: number, body: string): Promise<number> {
    const c = await this.rest.post<{ id: number }>(`/repos/${await this.repo(projectId)}/issues/${iid}/comments`, { body });
    return c.id;
  }

  async updateNote(projectId: number, _iid: number, noteId: number, body: string): Promise<void> {
    await this.rest.patch(`/repos/${await this.repo(projectId)}/issues/comments/${noteId}`, { body });
  }

  /** Conversation de la PR (commentaires d'issue de la PR), ordre chronologique. */
  async getMrNotes(projectId: number, mrIid: number): Promise<Note[]> {
    return this.comments(await this.repo(projectId), mrIid);
  }

  async commentMr(projectId: number, mrIid: number, body: string): Promise<void> {
    await this.postNote(projectId, mrIid, body);
  }

  /** Les commentaires d'une issue et ceux de la conversation d'une PR partagent la même API de réactions. */
  async reactToNote(target: NoteTarget, noteId: number, emoji: string): Promise<void> {
    await this.rest.post(`/repos/${await this.repo(target.projectId)}/issues/comments/${noteId}/reactions`, {
      content: reactionFor(emoji),
    });
  }

  async listOpenMrThreads(projectId: number, mrIid: number): Promise<MrThread[]> {
    const repo = await this.repo(projectId);
    const [owner, name] = repo.split("/");
    type Thread = {
      id: string;
      isResolved: boolean;
      path?: string | null;
      line?: number | null;
      originalLine?: number | null;
      comments: { nodes: { databaseId: number; body: string; createdAt: string; author?: { login: string } | null }[] };
    };
    const threads: MrThread[] = [];
    let after: string | null = null;
    for (let page = 0; page < 10; page++) {
      const data: {
        repository: {
          pullRequest: { reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Thread[] } } | null;
        } | null;
      } = await this.rest.graphql(
        `query SprintSaverThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
          repository(owner: $owner, name: $name) {
            pullRequest(number: $number) {
              reviewThreads(first: 50, after: $after) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  id isResolved path line originalLine
                  comments(first: 50) { nodes { databaseId body createdAt author { login } } }
                }
              }
            }
          }
        }`,
        { owner, name, number: mrIid, after },
      );
      const conn = data.repository?.pullRequest?.reviewThreads;
      if (!conn) break;
      for (const t of conn.nodes) {
        if (t.isResolved) continue;
        const line = t.line ?? t.originalLine ?? undefined;
        threads.push({
          id: t.id,
          notes: t.comments.nodes.map((c) => ({
            id: c.databaseId,
            authorUsername: c.author?.login ?? "",
            body: c.body,
            createdAt: c.createdAt,
          })),
          ...(t.path ? { file: t.path } : {}),
          ...(line ? { line } : {}),
        });
      }
      if (!conn.pageInfo.hasNextPage) break;
      after = conn.pageInfo.endCursor;
    }
    return threads;
  }

  async replyToMrThread(_projectId: number, _mrIid: number, threadId: string, body: string): Promise<void> {
    await this.rest.graphql(
      `mutation SprintSaverReply($id: ID!, $body: String!) {
        addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } }
      }`,
      { id: threadId, body },
    );
  }

  async resolveMrThread(_projectId: number, _mrIid: number, threadId: string): Promise<void> {
    await this.rest.graphql(
      `mutation SprintSaverResolve($id: ID!) {
        resolveReviewThread(input: { threadId: $id }) { thread { id } }
      }`,
      { id: threadId },
    );
  }

  async deleteBranch(projectId: number, branch: string): Promise<void> {
    try {
      await this.rest.delete(`/repos/${await this.repo(projectId)}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
    } catch (err) {
      // 422 « Reference does not exist » ou 404 : la branche n'existe pas.
      if (isStatus(err, 404, 422)) return;
      throw err;
    }
  }

  /**
   * Passe le ticket au rôle donné par ses labels : ajout du label du rôle, retrait de ceux des autres rôles. GitHub
   * n'a pas de statut natif d'issue : une cible native est refusée (config à corriger).
   */
  async setStatus(project: ProjectConfig, iid: number, role: StatusRole): Promise<void> {
    const mapping = project.status;
    const target = mapping[role];
    if (target.kind !== "label") {
      throw new Error(`statut natif « ${target.name} » impossible sur GitHub : mappe le rôle ${role} sur un label (sprintsaver init)`);
    }
    const others = [
      ...new Set(
        ROLES.filter((r) => r !== role)
          .map((r) => mapping[r])
          .flatMap((t) => (t.kind === "label" && t.name !== target.name ? [t.name] : [])),
      ),
    ];
    await this.addLabel(project.id, iid, target.name);
    for (const name of others) await this.removeLabel(project.id, iid, name);
  }

  async findOpenMrForBranch(projectId: number, sourceBranch: string): Promise<MrRef | null> {
    const repo = await this.repo(projectId);
    const owner = repo.split("/")[0]!;
    const pulls = await this.rest.get<RawPull[]>(`/repos/${repo}/pulls`, { head: `${owner}:${sourceBranch}`, state: "open" });
    const pr = pulls[0];
    return pr ? { iid: pr.number, webUrl: pr.html_url } : null;
  }

  async createDraftMr(input: {
    projectId: number;
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description: string;
  }): Promise<MrRef> {
    const repo = await this.repo(input.projectId);
    const title = stripGitHubDraftPrefix(input.title);
    const create = (draft: boolean) =>
      this.rest.post<RawPull>(`/repos/${repo}/pulls`, {
        title: draft ? title : `Draft: ${title}`,
        head: input.sourceBranch,
        base: input.targetBranch,
        body: input.description,
        draft,
      });
    try {
      let pr: RawPull;
      try {
        pr = await create(true);
      } catch (err) {
        // Dépôt sans PR brouillon (dépôt privé d'un compte gratuit) : PR ordinaire au titre préfixé.
        if (!(isStatus(err, 422) && /draft[^.]*not supported|not supported[^.]*draft/i.test(errMsg(err)))) throw err;
        log.info({ repo, branch: input.sourceBranch }, "PR brouillon refusée par le dépôt : PR ordinaire préfixée « Draft: »");
        pr = await create(false);
      }
      return { iid: pr.number, webUrl: pr.html_url };
    } catch (err) {
      // 422 (PR déjà ouverte) ou réponse perdue alors que la PR a pu être créée : on revérifie.
      const existing = await this.findOpenMrForBranch(input.projectId, input.sourceBranch).catch(() => null);
      if (existing) {
        log.warn(
          { repo, branch: input.sourceBranch, pr: existing.iid, err: errMsg(err) },
          "Création de PR en erreur, mais une PR ouverte existe pour la branche : elle est réutilisée",
        );
        return existing;
      }
      throw err;
    }
  }

  async updateMr(projectId: number, mrIid: number, patch: MrPatch): Promise<void> {
    const repo = await this.repo(projectId);
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.description !== undefined) body.body = patch.description;
    if (Object.keys(body).length > 0) await this.rest.patch(`/repos/${repo}/pulls/${mrIid}`, body);
    if (patch.assignees !== undefined) {
      await this.rest.patch(`/repos/${repo}/issues/${mrIid}`, { assignees: patch.assignees.map((u) => u.username) });
    }
  }

  /** Sort la PR du brouillon (GraphQL : l'API REST ne sait pas le faire) et retire un préfixe « Draft: » du titre. */
  async markMrReady(projectId: number, mrIid: number): Promise<void> {
    const repo = await this.repo(projectId);
    const pr = await this.rest.get<RawPull>(`/repos/${repo}/pulls/${mrIid}`);
    if (pr.draft) {
      await this.rest.graphql(
        `mutation SprintSaverReady($id: ID!) {
          markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } }
        }`,
        { id: pr.node_id },
      );
    }
    const title = stripGitHubDraftPrefix(pr.title);
    if (title !== pr.title) await this.rest.patch(`/repos/${repo}/pulls/${mrIid}`, { title });
  }

  /**
   * Range l'image sur la branche orpheline des captures (créée au premier appel) par l'API Git Data, et renvoie son
   * adresse épinglée au commit : elle s'affiche dans la PR pour qui peut lire le dépôt.
   */
  async uploadFile(projectId: number, filePath: string): Promise<{ markdown: string; url: string }> {
    const repo = await this.repo(projectId);
    const name = basename(filePath).replace(/[^A-Za-z0-9._-]/g, "_");
    const path = `captures/${new Date().toISOString().slice(0, 7)}/${randomBytes(4).toString("hex")}-${name}`;
    const blob = await this.rest.post<{ sha: string }>(`/repos/${repo}/git/blobs`, {
      content: (await readFile(filePath)).toString("base64"),
      encoding: "base64",
    });
    for (let attempt = 0; ; attempt++) {
      let parent: string | undefined;
      try {
        parent = (await this.rest.get<RawRef>(`/repos/${repo}/git/ref/heads/${CAPTURES_BRANCH}`)).object.sha;
      } catch (err) {
        if (!isStatus(err, 404)) throw err;
      }
      const baseTree = parent
        ? (await this.rest.get<{ tree: { sha: string } }>(`/repos/${repo}/git/commits/${parent}`)).tree.sha
        : undefined;
      const tree = await this.rest.post<{ sha: string }>(`/repos/${repo}/git/trees`, {
        ...(baseTree ? { base_tree: baseTree } : {}),
        tree: [{ path, mode: "100644", type: "blob", sha: blob.sha }],
      });
      const commit = await this.rest.post<{ sha: string }>(`/repos/${repo}/git/commits`, {
        message: `captures: ${name}`,
        tree: tree.sha,
        parents: parent ? [parent] : [],
      });
      try {
        if (parent) await this.rest.patch(`/repos/${repo}/git/refs/heads/${CAPTURES_BRANCH}`, { sha: commit.sha });
        else await this.rest.post(`/repos/${repo}/git/refs`, { ref: `refs/heads/${CAPTURES_BRANCH}`, sha: commit.sha });
      } catch (err) {
        // Branche avancée ou créée entre-temps : on recommence une fois sur son nouvel état.
        if (attempt === 0 && isStatus(err, 409, 422)) continue;
        throw err;
      }
      const url = `${this.rest.webUrl}/${repo}/blob/${commit.sha}/${path}?raw=true`;
      return { url, markdown: `![${name}](${url})` };
    }
  }

  // --- Pipelines (GitHub Actions) -------------------------------------------

  waitForPipeline(input: {
    project: ProjectConfig;
    sha: string;
    branch: string;
    mrIid?: number;
    timeoutMs: number;
    pollMs?: number;
    appearTimeoutMs?: number;
  }): Promise<PipelineOutcome> {
    return this.actions.waitForPipeline({ ...input, projectId: input.project.id });
  }

  retryJobsAndWait(input: {
    project: ProjectConfig;
    pipeline: Pipeline;
    jobs: Job[];
    timeoutMs: number;
    pollMs?: number;
  }): Promise<PipelineOutcome> {
    return this.actions.retryJobsAndWait({ ...input, projectId: input.project.id });
  }

  latestFinishedPipeline(projectId: number, ref: string): Promise<Pipeline | null> {
    return this.actions.latestFinishedPipeline(projectId, ref);
  }

  pipelineFailedJobs(projectId: number, pipelineId: number): Promise<Job[]> {
    return this.actions.pipelineFailedJobs(projectId, pipelineId);
  }

  jobLog(projectId: number, jobId: number, maxChars?: number): Promise<string> {
    return this.actions.jobLog(projectId, jobId, maxChars);
  }

  // --- Lecture seule (MCP) ---------------------------------------------------

  async searchIssues(projectId: number, query: string, state: "opened" | "closed" | "all", limit = 5): Promise<IssueSummary[]> {
    const repo = await this.repo(projectId);
    const q = [
      query.trim(),
      `repo:${repo}`,
      "is:issue",
      ...(state === "opened" ? ["is:open"] : state === "closed" ? ["is:closed"] : []),
    ].join(" ");
    const res = await this.rest.get<{ items: RawIssue[] }>("/search/issues", { q, per_page: limit });
    return res.items.slice(0, limit).map((i) => toSummary(projectId, i));
  }

  async closingMrs(projectId: number, iid: number): Promise<MrSummary[]> {
    const repo = await this.repo(projectId);
    const [owner, name] = repo.split("/");
    const data = await this.rest.graphql<{
      repository: {
        issue: {
          closedByPullRequestsReferences: {
            nodes: { number: number; url: string; title: string; state: string; mergedAt: string | null }[];
          };
        } | null;
      } | null;
    }>(
      `query SprintSaverClosing($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          issue(number: $number) {
            closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
              nodes { number url title state mergedAt }
            }
          }
        }
      }`,
      { owner, name, number: iid },
    );
    return (data.repository?.issue?.closedByPullRequestsReferences.nodes ?? []).map((p) => ({
      iid: p.number,
      webUrl: p.url,
      title: p.title,
      state: p.state === "MERGED" ? "merged" : p.state === "OPEN" ? "opened" : "closed",
      mergedAt: p.mergedAt,
    }));
  }

  async mrDiff(projectId: number, mrIid: number, maxChars = DEFAULT_DIFF_CHARS): Promise<string> {
    const diff = await this.rest.text(`/repos/${await this.repo(projectId)}/pulls/${mrIid}`, undefined, {
      Accept: "application/vnd.github.diff",
    });
    return head(diff, maxChars);
  }
}
