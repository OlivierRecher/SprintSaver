import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigSchema, ProjectConfigSchema, type ProjectConfig } from "../../src/config/schema.js";
import { CAPTURES_BRANCH, createGitHubApi } from "../../src/github/api.js";
import { fakeFetch, type FakeRequest, type FakeRoute } from "../helpers/fake-fetch.js";

const TOKEN = "gho_SECRET";

const rawProject = (over: Record<string, unknown> = {}) => ({
  name: "app",
  id: 42,
  path: "acme/app",
  httpUrl: "https://github.com/acme/app.git",
  status: { mode: "labels", inProgress: "st::doing", inReview: "st::review", blocked: "st::blocked" },
  ...over,
});

function project(over: Record<string, unknown> = {}): ProjectConfig {
  return ProjectConfigSchema.parse(rawProject(over));
}

function setup(routes: FakeRoute[]) {
  const ff = fakeFetch(routes);
  const config = ConfigSchema.parse({ forge: { kind: "github", username: "me", userId: 1 }, projects: [rawProject()] });
  const api = createGitHubApi(config, { fetch: ff.fetch, sleep: async () => {}, retryDelayMs: 1 }, TOKEN);
  return { api, calls: ff.calls };
}

const rawIssue = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `T${number}`,
  state: "open",
  html_url: `https://github.com/acme/app/issues/${number}`,
  labels: [{ name: "auto::ready" }],
  body: null,
  user: { login: "alice" },
  created_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const graphqlOf = (req: FakeRequest) => req.body as { query: string; variables: Record<string, unknown> };

const tmpDirs: string[] = [];
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sprintsaver-gh-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("GitHubApiImpl : dépôts et utilisateur", () => {
  it("dépôt d'un id : celui de la config, sinon lu une seule fois par /repositories/:id", async () => {
    const { api, calls } = setup([
      { path: "/repositories/99", respond: { json: { id: 99, full_name: "acme/other" } } },
      { method: "POST", path: /\/issues\/1\/labels$/, respond: { json: [] } },
    ]);
    await api.addLabel(42, 1, "bug");
    await api.addLabel(99, 1, "bug");
    await api.addLabel(99, 1, "bug");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /repos/acme/app/issues/1/labels",
      "GET /repositories/99",
      "POST /repos/acme/other/issues/1/labels",
      "POST /repos/acme/other/issues/1/labels",
    ]);
  });

  it("currentUser : login comme username, nom par défaut le login", async () => {
    const { api } = setup([{ path: "/user", respond: { json: { id: 7, login: "octo", name: null } } }]);
    expect(await api.currentUser()).toEqual({ id: 7, username: "octo", name: "octo" });
  });
});

describe("GitHubApiImpl.listQueuedIssues", () => {
  it("FIFO par date du dernier ajout du label, PR exclues, date de création à défaut d'événement", async () => {
    const labeled = (id: number, name: string, at: string) => ({ id, event: "labeled", created_at: at, label: { name } });
    const { api, calls } = setup([
      {
        path: "/repos/acme/app/issues",
        respond: {
          json: [
            rawIssue(1),
            rawIssue(2, { created_at: "2026-02-01T00:00:00Z" }),
            rawIssue(3, { pull_request: { url: "x" } }),
            rawIssue(4, { created_at: "2026-01-15T00:00:00Z" }),
          ],
        },
      },
      {
        path: "/repos/acme/app/issues/1/events",
        respond: {
          json: [
            labeled(10, "auto::ready", "2026-03-01T00:00:00Z"),
            { id: 11, event: "unlabeled", created_at: "2026-03-02T00:00:00Z", label: { name: "auto::ready" } },
            labeled(12, "auto::ready", "2026-05-01T00:00:00Z"),
          ],
        },
      },
      {
        path: "/repos/acme/app/issues/2/events",
        respond: { json: [labeled(20, "auto::ready", "2026-04-01T00:00:00Z"), labeled(21, "bug", "2026-06-01T00:00:00Z")] },
      },
      { path: "/repos/acme/app/issues/4/events", respond: { status: 500, text: "oops" } },
      { path: "/repos/acme/web/issues", respond: { status: 410, text: "Issues are disabled for this repo" } },
    ]);
    const app = project();
    const web = project({ name: "web", id: 43, path: "acme/web" });
    const queued = await api.listQueuedIssues([app, web], "auto::ready");
    expect(queued.map((q) => [q.project.name, q.iid, q.title, q.labeledAt])).toEqual([
      ["app", 4, "T4", "2026-01-15T00:00:00Z"],
      ["app", 2, "T2", "2026-04-01T00:00:00Z"],
      ["app", 1, "T1", "2026-05-01T00:00:00Z"],
    ]);
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      per_page: "100",
      state: "open",
      labels: "auto::ready",
      sort: "created",
      direction: "asc",
    });
  });
});

describe("GitHubApiImpl : tickets", () => {
  it("getIssue : rendu complet demandé, labels (chaînes ou objets), type d'issue en minuscules, état fermé", async () => {
    const { api, calls } = setup([
      {
        path: "/repos/acme/app/issues/3",
        respond: {
          json: rawIssue(3, {
            state: "closed",
            labels: ["bug", { name: "auto::ready" }, { name: null }],
            type: { name: "Bug" },
            body: "Corps",
          }),
        },
      },
      { path: "/repos/acme/app/issues/4", respond: { json: rawIssue(4, { user: null }) } },
    ]);
    expect(await api.getIssue(42, 3)).toEqual({
      projectId: 42,
      iid: 3,
      title: "T3",
      state: "closed",
      webUrl: "https://github.com/acme/app/issues/3",
      labels: ["bug", "auto::ready"],
      description: "Corps",
      issueType: "bug",
      authorUsername: "alice",
      createdAt: "2026-01-01T00:00:00Z",
    });
    expect(calls[0]!.headers.Accept).toBe("application/vnd.github.full+json");
    expect(await api.getIssue(42, 4)).toMatchObject({ state: "opened", description: "", issueType: "issue", authorUsername: "" });
  });

  it("updateIssueDescription : PATCH du corps de l'issue", async () => {
    const { api, calls } = setup([{ method: "PATCH", path: "/repos/acme/app/issues/3", respond: { json: {} } }]);
    await api.updateIssueDescription(42, 3, "- [x] fait");
    expect(calls[0]!.body).toEqual({ body: "- [x] fait" });
  });

  it("getLinkedIssues : issue parente et sous-issues ; projectId 0 pour un autre dépôt", async () => {
    const node = (number: number, extra: Record<string, unknown> = {}) => ({
      number,
      title: `L${number}`,
      state: "OPEN",
      url: `https://github.com/acme/app/issues/${number}`,
      body: `corps ${number}`,
      createdAt: "2026-01-02T00:00:00Z",
      author: { login: "bob" },
      repository: { nameWithOwner: "acme/app" },
      ...extra,
    });
    const { api, calls } = setup([
      {
        method: "POST",
        path: "/graphql",
        respond: {
          json: {
            data: {
              repository: {
                issue: {
                  parent: node(1),
                  subIssues: {
                    nodes: [node(5, { state: "CLOSED", author: null }), node(9, { repository: { nameWithOwner: "acme/lib" } })],
                  },
                },
              },
            },
          },
        },
      },
    ]);
    const linked = await api.getLinkedIssues(42, 3);
    expect(linked.map((i) => [i.projectId, i.iid, i.state, i.authorUsername])).toEqual([
      [42, 1, "opened", "bob"],
      [42, 5, "closed", ""],
      [0, 9, "opened", "bob"],
    ]);
    expect(linked[0]).toMatchObject({
      title: "L1",
      webUrl: "https://github.com/acme/app/issues/1",
      description: "corps 1",
      issueType: "issue",
      labels: [],
    });
    expect(graphqlOf(calls[0]!).variables).toEqual({ owner: "acme", name: "app", number: 3 });
  });

  it("getLinkedIssues : instance sans sous-issues (erreur GraphQL) → []", async () => {
    const { api } = setup([
      { method: "POST", path: "/graphql", respond: { json: { errors: [{ message: "Field 'subIssues' doesn't exist on type 'Issue'" }] } } },
    ]);
    expect(await api.getLinkedIssues(42, 3)).toEqual([]);
  });
});

describe("GitHubApiImpl : labels et statuts", () => {
  it("addLabel et removeLabel (nom encodé) ; label déjà absent : sans erreur ; autre erreur : levée", async () => {
    const { api, calls } = setup([
      { method: "POST", path: "/repos/acme/app/issues/1/labels", respond: { json: [] } },
      { method: "DELETE", path: "/repos/acme/app/issues/1/labels/st::doing", respond: { json: [] } },
      { method: "DELETE", path: "/repos/acme/app/issues/2/labels/st::doing", respond: { status: 404, text: "Label does not exist" } },
      { method: "DELETE", path: "/repos/acme/app/issues/3/labels/st::doing", respond: { status: 403, text: "no" } },
    ]);
    await api.addLabel(42, 1, "st::doing");
    expect(calls[0]!.body).toEqual({ labels: ["st::doing"] });
    await api.removeLabel(42, 1, "st::doing");
    expect(calls[1]!.url).toBe("https://api.github.com/repos/acme/app/issues/1/labels/st%3A%3Adoing");
    await api.removeLabel(42, 2, "st::doing");
    await expect(api.removeLabel(42, 3, "st::doing")).rejects.toThrow(/HTTP 403/);
  });

  it("setStatus : ajoute le label du rôle et retire ceux des autres rôles, sans doublon ni retrait du label posé", async () => {
    const { api, calls } = setup([
      { method: "POST", path: "/repos/acme/app/issues/1/labels", respond: { json: [] } },
      { method: "DELETE", path: /^\/repos\/acme\/app\/issues\/1\/labels\//, respond: { json: [] } },
    ]);
    await api.setStatus(project(), 1, "inReview");
    expect(calls.map((c) => `${c.method} ${decodeURIComponent(c.path)}`)).toEqual([
      "POST /repos/acme/app/issues/1/labels",
      "DELETE /repos/acme/app/issues/1/labels/st::doing",
      "DELETE /repos/acme/app/issues/1/labels/st::blocked",
    ]);
    expect(calls[0]!.body).toEqual({ labels: ["st::review"] });

    calls.length = 0;
    const shared = project({ status: { mode: "labels", inProgress: "st::doing", inReview: "st::doing", blocked: "st::blocked" } });
    await api.setStatus(shared, 1, "inProgress");
    expect(calls.map((c) => `${c.method} ${decodeURIComponent(c.path)}`)).toEqual([
      "POST /repos/acme/app/issues/1/labels",
      "DELETE /repos/acme/app/issues/1/labels/st::blocked",
    ]);
  });

  it("setStatus : un statut natif est refusé sur GitHub, sans appel", async () => {
    const { api, calls } = setup([]);
    const native = project({
      status: {
        inProgress: { kind: "native", id: "gid://x/1", name: "In progress" },
        inReview: { kind: "label", name: "st::review" },
        blocked: { kind: "label", name: "st::blocked" },
      },
    });
    await expect(api.setStatus(native, 1, "inProgress")).rejects.toThrow(/statut natif « In progress » impossible sur GitHub/);
    expect(calls).toHaveLength(0);
  });
});

describe("GitHubApiImpl : commentaires et réactions", () => {
  const rawComment = (id: number, body: string, at: string, extra: Record<string, unknown> = {}) => ({
    id,
    body,
    user: { login: "bob" },
    created_at: at,
    ...extra,
  });

  it("getIssueNotes : toutes les pages (rendu complet), ordre chronologique", async () => {
    const { api, calls } = setup([
      {
        path: "/repos/acme/app/issues/1/comments",
        respond: (req) =>
          req.query.get("page") === "2"
            ? { json: [rawComment(3, "trois", "2026-01-01T00:00:01Z", { user: null })] }
            : {
                json: [rawComment(2, "deux", "2026-01-03T00:00:00Z"), rawComment(1, "un", "2026-01-01T00:00:00Z")],
                headers: { link: '<https://api.github.com/repos/acme/app/issues/1/comments?per_page=100&page=2>; rel="next"' },
              },
      },
    ]);
    expect((await api.getIssueNotes(42, 1)).map((n) => [n.id, n.authorUsername, n.body])).toEqual([
      [1, "bob", "un"],
      [3, "", "trois"],
      [2, "bob", "deux"],
    ]);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.headers.Accept === "application/vnd.github.full+json")).toBe(true);
    expect(calls[0]!.query.get("per_page")).toBe("100");
  });

  it("postNote renvoie l'id ; updateNote, comment, getMrNotes et commentMr passent par les commentaires d'issue", async () => {
    const { api, calls } = setup([
      { method: "POST", path: /^\/repos\/acme\/app\/issues\/\d+\/comments$/, respond: { status: 201, json: { id: 77 } } },
      { method: "PATCH", path: "/repos/acme/app/issues/comments/77", respond: { json: {} } },
      { path: "/repos/acme/app/issues/5/comments", respond: { json: [rawComment(8, "/saver fix", "2026-01-01T00:00:00Z")] } },
    ]);
    expect(await api.postNote(42, 1, "statut")).toBe(77);
    await api.updateNote(42, 1, 77, "statut 2");
    await api.comment(42, 1, "salut");
    await api.commentMr(42, 5, "ok");
    expect((await api.getMrNotes(42, 5)).map((n) => n.body)).toEqual(["/saver fix"]);
    expect(calls.map((c) => [c.method, c.path, (c.body as { body?: string } | undefined)?.body])).toEqual([
      ["POST", "/repos/acme/app/issues/1/comments", "statut"],
      ["PATCH", "/repos/acme/app/issues/comments/77", "statut 2"],
      ["POST", "/repos/acme/app/issues/1/comments", "salut"],
      ["POST", "/repos/acme/app/issues/5/comments", "ok"],
      ["GET", "/repos/acme/app/issues/5/comments", undefined],
    ]);
  });

  it("reactToNote : réaction GitHub correspondante, même API pour un ticket et une PR", async () => {
    const { api, calls } = setup([
      { method: "POST", path: "/repos/acme/app/issues/comments/9/reactions", respond: { status: 201, json: {} } },
    ]);
    await api.reactToNote({ kind: "issue", projectId: 42, iid: 1 }, 9, "white_check_mark");
    await api.reactToNote({ kind: "mr", projectId: 42, iid: 5 }, 9, "x");
    expect(calls.map((c) => c.body)).toEqual([{ content: "+1" }, { content: "confused" }]);
  });
});

describe("GitHubApiImpl : fils de review", () => {
  it("listOpenMrThreads : toutes les pages, fils résolus exclus, fichier et ligne (ou ligne d'origine)", async () => {
    const comment = (id: number, login: string | null) => ({
      databaseId: id,
      body: `c${id}`,
      createdAt: "2026-01-01T00:00:00Z",
      author: login ? { login } : null,
    });
    const { api, calls } = setup([
      {
        method: "POST",
        path: "/graphql",
        respond: (req) => {
          const page2 = graphqlOf(req).variables.after === "CUR1";
          const nodes = page2
            ? [{ id: "T3", isResolved: false, path: null, line: null, originalLine: null, comments: { nodes: [comment(3, null)] } }]
            : [
                {
                  id: "T1",
                  isResolved: false,
                  path: "src/a.ts",
                  line: null,
                  originalLine: 12,
                  comments: { nodes: [comment(1, "bob"), comment(2, "me")] },
                },
                { id: "T2", isResolved: true, path: "src/b.ts", line: 3, originalLine: 3, comments: { nodes: [comment(9, "bob")] } },
              ];
          return {
            json: {
              data: {
                repository: {
                  pullRequest: { reviewThreads: { pageInfo: { hasNextPage: !page2, endCursor: page2 ? null : "CUR1" }, nodes } },
                },
              },
            },
          };
        },
      },
    ]);
    expect(await api.listOpenMrThreads(42, 5)).toEqual([
      {
        id: "T1",
        file: "src/a.ts",
        line: 12,
        notes: [
          { id: 1, authorUsername: "bob", body: "c1", createdAt: "2026-01-01T00:00:00Z" },
          { id: 2, authorUsername: "me", body: "c2", createdAt: "2026-01-01T00:00:00Z" },
        ],
      },
      { id: "T3", notes: [{ id: 3, authorUsername: "", body: "c3", createdAt: "2026-01-01T00:00:00Z" }] },
    ]);
    expect(calls.map((c) => graphqlOf(c).variables)).toEqual([
      { owner: "acme", name: "app", number: 5, after: null },
      { owner: "acme", name: "app", number: 5, after: "CUR1" },
    ]);
  });

  it("listOpenMrThreads : PR introuvable → []", async () => {
    const { api } = setup([{ method: "POST", path: "/graphql", respond: { json: { data: { repository: { pullRequest: null } } } } }]);
    expect(await api.listOpenMrThreads(42, 5)).toEqual([]);
  });

  it("replyToMrThread et resolveMrThread : mutations GraphQL sur l'id du fil", async () => {
    const { api, calls } = setup([{ method: "POST", path: "/graphql", respond: { json: { data: {} } } }]);
    await api.replyToMrThread(42, 5, "PRRT_1", "Corrigé");
    await api.resolveMrThread(42, 5, "PRRT_1");
    expect(graphqlOf(calls[0]!).query).toContain("addPullRequestReviewThreadReply");
    expect(graphqlOf(calls[0]!).variables).toEqual({ id: "PRRT_1", body: "Corrigé" });
    expect(graphqlOf(calls[1]!).query).toContain("resolveReviewThread");
    expect(graphqlOf(calls[1]!).variables).toEqual({ id: "PRRT_1" });
  });
});

describe("GitHubApiImpl : pull requests", () => {
  const rawPull = (number: number, extra: Record<string, unknown> = {}) => ({
    number,
    html_url: `https://github.com/acme/app/pull/${number}`,
    title: "Ajoute l'export",
    state: "open",
    draft: true,
    node_id: `PR_${number}`,
    ...extra,
  });

  it("findOpenMrForBranch : PR ouverte de la branche (owner:branche), sinon null", async () => {
    const { api, calls } = setup([
      { path: "/repos/acme/app/pulls", respond: (req) => ({ json: req.query.get("head") === "acme:saver/1-x" ? [rawPull(7)] : [] }) },
    ]);
    expect(await api.findOpenMrForBranch(42, "saver/1-x")).toEqual({ iid: 7, webUrl: "https://github.com/acme/app/pull/7" });
    expect(calls[0]!.query.get("state")).toBe("open");
    expect(await api.findOpenMrForBranch(42, "saver/2-y")).toBeNull();
  });

  const draftInput = {
    projectId: 42,
    sourceBranch: "saver/1-x",
    targetBranch: "main",
    title: "Draft: Ajoute l'export",
    description: "Corps",
  };

  it("createDraftMr : PR brouillon, titre sans préfixe de brouillon", async () => {
    const { api, calls } = setup([{ method: "POST", path: "/repos/acme/app/pulls", respond: { status: 201, json: rawPull(7) } }]);
    expect(await api.createDraftMr(draftInput)).toEqual({ iid: 7, webUrl: "https://github.com/acme/app/pull/7" });
    expect(calls[0]!.body).toEqual({ title: "Ajoute l'export", head: "saver/1-x", base: "main", body: "Corps", draft: true });
  });

  it("createDraftMr : PR brouillon refusée par le dépôt (422) → PR ordinaire au titre préfixé « Draft: »", async () => {
    const { api, calls } = setup([
      {
        method: "POST",
        path: "/repos/acme/app/pulls",
        respond: (req) =>
          (req.body as { draft: boolean }).draft
            ? {
                status: 422,
                json: {
                  message: "Validation Failed",
                  errors: [{ code: "custom", message: "Draft pull requests are not supported in this repository." }],
                },
              }
            : { status: 201, json: rawPull(8, { draft: false, title: "Draft: Ajoute l'export" }) },
      },
    ]);
    expect(await api.createDraftMr(draftInput)).toEqual({ iid: 8, webUrl: "https://github.com/acme/app/pull/8" });
    const sent = calls.map((c) => c.body as { title: string; draft: boolean });
    expect(sent.map((b) => [b.title, b.draft])).toEqual([
      ["Ajoute l'export", true],
      ["Draft: Ajoute l'export", false],
    ]);
  });

  it("createDraftMr : PR déjà ouverte pour la branche (422) → elle est réutilisée", async () => {
    const { api, calls } = setup([
      {
        method: "POST",
        path: "/repos/acme/app/pulls",
        respond: {
          status: 422,
          json: { message: "Validation Failed", errors: [{ message: "A pull request already exists for acme:saver/1-x." }] },
        },
      },
      { path: "/repos/acme/app/pulls", respond: { json: [rawPull(6)] } },
    ]);
    expect(await api.createDraftMr(draftInput)).toEqual({ iid: 6, webUrl: "https://github.com/acme/app/pull/6" });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("createDraftMr : échec sans PR ouverte → l'erreur remonte (POST non rejoué)", async () => {
    const { api, calls } = setup([
      { method: "POST", path: "/repos/acme/app/pulls", respond: { status: 500, text: "boom" } },
      { path: "/repos/acme/app/pulls", respond: { json: [] } },
    ]);
    await expect(api.createDraftMr(draftInput)).rejects.toThrow(/POST \/repos\/acme\/app\/pulls → HTTP 500/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("updateMr : titre et description sur la PR, assignés par login sur l'issue de la PR ; patch vide sans appel", async () => {
    const { api, calls } = setup([
      { method: "PATCH", path: "/repos/acme/app/pulls/7", respond: { json: {} } },
      { method: "PATCH", path: "/repos/acme/app/issues/7", respond: { json: {} } },
    ]);
    await api.updateMr(42, 7, { title: "Ajoute l'export", description: "Corps", assignees: [{ id: 1, username: "me" }] });
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ["/repos/acme/app/pulls/7", { title: "Ajoute l'export", body: "Corps" }],
      ["/repos/acme/app/issues/7", { assignees: ["me"] }],
    ]);
    calls.length = 0;
    await api.updateMr(42, 7, { assignees: [] });
    expect(calls.map((c) => [c.path, c.body])).toEqual([["/repos/acme/app/issues/7", { assignees: [] }]]);
    calls.length = 0;
    await api.updateMr(42, 7, {});
    expect(calls).toHaveLength(0);
  });

  it("markMrReady : PR brouillon sortie du brouillon par GraphQL (node_id), titre inchangé", async () => {
    const { api, calls } = setup([
      { path: "/repos/acme/app/pulls/7", respond: { json: rawPull(7) } },
      { method: "POST", path: "/graphql", respond: { json: { data: { markPullRequestReadyForReview: { pullRequest: { id: "PR_7" } } } } } },
    ]);
    await api.markMrReady(42, 7);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /repos/acme/app/pulls/7", "POST /graphql"]);
    expect(graphqlOf(calls[1]!).query).toContain("markPullRequestReadyForReview");
    expect(graphqlOf(calls[1]!).variables).toEqual({ id: "PR_7" });
  });

  it("markMrReady : PR ordinaire au titre préfixé → titre nettoyé, sans GraphQL", async () => {
    const { api, calls } = setup([
      { path: "/repos/acme/app/pulls/8", respond: { json: rawPull(8, { draft: false, title: "Draft: Ajoute l'export" }) } },
      { method: "PATCH", path: "/repos/acme/app/pulls/8", respond: { json: {} } },
    ]);
    await api.markMrReady(42, 8);
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["GET", "/repos/acme/app/pulls/8", undefined],
      ["PATCH", "/repos/acme/app/pulls/8", { title: "Ajoute l'export" }],
    ]);
  });

  it("deleteBranch : DELETE de la référence (segments encodés) ; branche absente (404, 422) sans erreur ; autre erreur levée", async () => {
    const { api, calls } = setup([
      { method: "DELETE", path: "/repos/acme/app/git/refs/heads/saver/1-x", respond: { status: 204 } },
      { method: "DELETE", path: "/repos/acme/app/git/refs/heads/gone", respond: { status: 422, text: "Reference does not exist" } },
      { method: "DELETE", path: "/repos/acme/app/git/refs/heads/missing", respond: { status: 404 } },
      { method: "DELETE", path: "/repos/acme/app/git/refs/heads/protected", respond: { status: 403, text: "protected" } },
    ]);
    await api.deleteBranch(42, "saver/1-x");
    expect(calls[0]!.url).toBe("https://api.github.com/repos/acme/app/git/refs/heads/saver/1-x");
    await api.deleteBranch(42, "gone");
    await api.deleteBranch(42, "missing");
    await expect(api.deleteBranch(42, "protected")).rejects.toThrow(/HTTP 403/);
  });

  it("mrDiff : diff de la PR (Accept diff), tronqué", async () => {
    const diff = `diff --git a/x b/x\n${"+ligne\n".repeat(50)}`;
    const { api, calls } = setup([{ path: "/repos/acme/app/pulls/7", respond: { text: diff } }]);
    expect(await api.mrDiff(42, 7)).toBe(diff);
    expect(calls[0]!.headers.Accept).toBe("application/vnd.github.diff");
    const cut = await api.mrDiff(42, 7, 20);
    expect(cut.startsWith(diff.slice(0, 20))).toBe(true);
    expect(cut).toMatch(/diff tronqué/);
  });
});

describe("GitHubApiImpl : lecture seule (MCP)", () => {
  it("searchIssues : recherche limitée au dépôt et aux issues, état traduit, nombre borné", async () => {
    const { api, calls } = setup([
      {
        path: "/search/issues",
        respond: { json: { total_count: 3, items: [rawIssue(1), rawIssue(2, { state: "closed" }), rawIssue(3)] } },
      },
    ]);
    const found = await api.searchIssues(42, " export csv ", "opened", 2);
    expect(found.map((i) => [i.iid, i.state])).toEqual([
      [1, "opened"],
      [2, "closed"],
    ]);
    expect(calls[0]!.query.get("q")).toBe("export csv repo:acme/app is:issue is:open");
    expect(calls[0]!.query.get("per_page")).toBe("2");
    await api.searchIssues(42, "bug", "closed");
    expect(calls[1]!.query.get("q")).toBe("bug repo:acme/app is:issue is:closed");
    await api.searchIssues(42, "bug", "all");
    expect(calls[2]!.query.get("q")).toBe("bug repo:acme/app is:issue");
  });

  it("closingMrs : PR qui ferment l'issue, état traduit (merged, opened, closed)", async () => {
    const pr = (number: number, state: string, mergedAt: string | null = null) => ({
      number,
      url: `https://github.com/acme/app/pull/${number}`,
      title: `PR ${number}`,
      state,
      mergedAt,
    });
    const { api, calls } = setup([
      {
        method: "POST",
        path: "/graphql",
        respond: {
          json: {
            data: {
              repository: {
                issue: {
                  closedByPullRequestsReferences: { nodes: [pr(1, "MERGED", "2026-02-01T00:00:00Z"), pr(2, "OPEN"), pr(3, "CLOSED")] },
                },
              },
            },
          },
        },
      },
    ]);
    expect(await api.closingMrs(42, 3)).toEqual([
      { iid: 1, webUrl: "https://github.com/acme/app/pull/1", title: "PR 1", state: "merged", mergedAt: "2026-02-01T00:00:00Z" },
      { iid: 2, webUrl: "https://github.com/acme/app/pull/2", title: "PR 2", state: "opened", mergedAt: null },
      { iid: 3, webUrl: "https://github.com/acme/app/pull/3", title: "PR 3", state: "closed", mergedAt: null },
    ]);
    expect(graphqlOf(calls[0]!).query).toContain("closedByPullRequestsReferences");
  });

  it("closingMrs : issue introuvable → []", async () => {
    const { api } = setup([{ method: "POST", path: "/graphql", respond: { json: { data: { repository: { issue: null } } } } }]);
    expect(await api.closingMrs(42, 3)).toEqual([]);
  });
});

describe("GitHubApiImpl : images du ticket", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const image = (bytes = PNG) => ({ bytes, headers: { "content-type": "image/png" } });

  it("sources du HTML rendu gardé à la lecture : jeton envoyé aux hôtes GitHub seulement, jamais avec une URL signée", async () => {
    const body = "Voir ![a](https://github.com/user-attachments/assets/a1) et ![b](https://example.com/b.png)";
    const bodyHtml = [
      '<p>Voir <img src="https://private-user-images.githubusercontent.com/1/a1.png?jwt=eyJ&amp;X=1" alt="a">',
      '<img src="https://github.com/user-attachments/assets/b2" alt="b2">',
      '<img src="https://camo.githubusercontent.com/c3" data-canonical-src="https://example.com/b.png"></p>',
      '<img src="https://example.com/third.png">',
    ].join("");
    const { api, calls } = setup([
      { path: "/repos/acme/app/issues/3", respond: { json: rawIssue(3, { body, body_html: bodyHtml }) } },
      { path: "/1/a1.png", respond: image(new Uint8Array([1])) },
      { path: "/user-attachments/assets/b2", respond: image(new Uint8Array([2])) },
      { path: "/c3", respond: image(new Uint8Array([3])) },
      { path: "/third.png", respond: image(new Uint8Array([4])) },
    ]);
    const issue = await api.getIssue(42, 3);
    const dir = await tmp();
    const res = await api.downloadImagesDetailed(project(), [issue.description], dir);
    expect(res.failed).toEqual([]);
    expect(res.saved).toHaveLength(4);
    expect([...(await readFile(res.saved[1]!))]).toEqual([2]);
    const imageCalls = calls.slice(1);
    expect(imageCalls.map((c) => [new URL(c.url).host, c.headers.Authorization ?? null])).toEqual([
      ["private-user-images.githubusercontent.com", null],
      ["github.com", `Bearer ${TOKEN}`],
      ["camo.githubusercontent.com", `Bearer ${TOKEN}`],
      ["example.com", null],
    ]);
    expect(calls.some((c) => c.path === "/markdown")).toBe(false);
  });

  it("texte non lu auparavant : rendu par POST /markdown dans le contexte du dépôt", async () => {
    const { api, calls } = setup([
      { method: "POST", path: "/markdown", respond: { text: '<p><img src="https://github.com/user-attachments/assets/r1"></p>' } },
      { path: "/user-attachments/assets/r1", respond: image() },
    ]);
    const dir = await tmp();
    const saved = await api.downloadImages(project(), ["![x](https://github.com/user-attachments/assets/r1)", "pas d'image ici"], dir);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.startsWith(dir)).toBe(true);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/markdown",
      body: { text: "![x](https://github.com/user-attachments/assets/r1)", mode: "gfm", context: "acme/app" },
    });
    expect(calls[0]!.headers.Accept).toBe("text/html");
    expect(calls).toHaveLength(2);
  });

  it("rendu impossible : URL du markdown ; échecs rendus (adresse sans paramètres, statut) sans interrompre les autres", async () => {
    const { api } = setup([
      { method: "POST", path: "/markdown", respond: { status: 500, text: "boom" } },
      { path: "/user-attachments/assets/ok", respond: image() },
      { path: "/user-attachments/assets/gone", respond: { status: 404, text: "Not Found" } },
      { path: "/page.png", respond: { text: "<html></html>", headers: { "content-type": "text/html" } } },
    ]);
    const dir = await tmp();
    const text = [
      "![a](https://github.com/user-attachments/assets/gone?token=abc)",
      "![b](https://example.com/page.png)",
      "![c](https://github.com/user-attachments/assets/ok)",
    ].join("\n");
    const res = await api.downloadImagesDetailed(project(), [text], dir);
    expect(res.saved).toHaveLength(1);
    expect(res.failed).toEqual([
      { url: "https://github.com/user-attachments/assets/gone", status: 404 },
      { url: "https://example.com/page.png" },
    ]);
  });

  it("aucun texte avec image : aucun appel", async () => {
    const { api, calls } = setup([]);
    expect(await api.downloadImagesDetailed(project(), ["rien", ""], await tmp())).toEqual({ saved: [], failed: [] });
    expect(calls).toHaveLength(0);
  });
});

describe("GitHubApiImpl.uploadFile (captures sur une branche orpheline)", () => {
  async function capture(name = "mon shot.png"): Promise<string> {
    const file = join(await tmp(), name);
    await writeFile(file, new Uint8Array([1, 2, 3]));
    return file;
  }

  it("première capture : blob, arbre et commit sans parent, puis création de la branche ; adresse épinglée au commit", async () => {
    const { api, calls } = setup([
      { method: "POST", path: "/repos/acme/app/git/blobs", respond: { status: 201, json: { sha: "blob1" } } },
      { path: `/repos/acme/app/git/ref/heads/${CAPTURES_BRANCH}`, respond: { status: 404, json: { message: "Not Found" } } },
      { method: "POST", path: "/repos/acme/app/git/trees", respond: { status: 201, json: { sha: "tree1" } } },
      { method: "POST", path: "/repos/acme/app/git/commits", respond: { status: 201, json: { sha: "commit1" } } },
      { method: "POST", path: "/repos/acme/app/git/refs", respond: { status: 201, json: {} } },
    ]);
    const res = await api.uploadFile(42, await capture());
    const month = new Date().toISOString().slice(0, 7);
    expect(res.url).toMatch(
      new RegExp(`^https://github\\.com/acme/app/blob/commit1/captures/${month}/[0-9a-f]{8}-mon_shot\\.png\\?raw=true$`),
    );
    expect(res.markdown).toBe(`![mon_shot.png](${res.url})`);
    const path = res.url.replace(/^.*\/blob\/commit1\//, "").replace(/\?raw=true$/, "");
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", "/repos/acme/app/git/blobs", { content: Buffer.from([1, 2, 3]).toString("base64"), encoding: "base64" }],
      ["GET", `/repos/acme/app/git/ref/heads/${CAPTURES_BRANCH}`, undefined],
      ["POST", "/repos/acme/app/git/trees", { tree: [{ path, mode: "100644", type: "blob", sha: "blob1" }] }],
      ["POST", "/repos/acme/app/git/commits", { message: "captures: mon_shot.png", tree: "tree1", parents: [] }],
      ["POST", "/repos/acme/app/git/refs", { ref: `refs/heads/${CAPTURES_BRANCH}`, sha: "commit1" }],
    ]);
  });

  it("branche existante, avancée entre-temps : recommence une fois sur son nouvel état", async () => {
    let refReads = 0;
    let refUpdates = 0;
    const { api, calls } = setup([
      { method: "POST", path: "/repos/acme/app/git/blobs", respond: { status: 201, json: { sha: "blob1" } } },
      {
        path: `/repos/acme/app/git/ref/heads/${CAPTURES_BRANCH}`,
        respond: () => ({ json: { object: { sha: ++refReads === 1 ? "p1" : "p2" } } }),
      },
      { path: /^\/repos\/acme\/app\/git\/commits\/p\d$/, respond: (req) => ({ json: { tree: { sha: `tree-${req.path.slice(-2)}` } } }) },
      {
        method: "POST",
        path: "/repos/acme/app/git/trees",
        respond: (req) => ({ status: 201, json: { sha: `t-${(req.body as { base_tree: string }).base_tree}` } }),
      },
      {
        method: "POST",
        path: "/repos/acme/app/git/commits",
        respond: (req) => ({ status: 201, json: { sha: `c-${(req.body as { parents: string[] }).parents[0]}` } }),
      },
      {
        method: "PATCH",
        path: `/repos/acme/app/git/refs/heads/${CAPTURES_BRANCH}`,
        respond: () => (++refUpdates === 1 ? { status: 422, text: "Update is not a fast forward" } : { json: {} }),
      },
    ]);
    const res = await api.uploadFile(42, await capture("shot.png"));
    expect(res.url).toMatch(/\/blob\/c-p2\/captures\//);
    expect(calls.filter((c) => c.method === "POST" && c.path === "/repos/acme/app/git/blobs")).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/repos/acme/app/git/trees").map((c) => (c.body as { base_tree: string }).base_tree)).toEqual([
      "tree-p1",
      "tree-p2",
    ]);
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ sha: "c-p1" }, { sha: "c-p2" }]);
  });

  it("deuxième conflit : l'erreur remonte", async () => {
    const { api } = setup([
      { method: "POST", path: "/repos/acme/app/git/blobs", respond: { json: { sha: "blob1" } } },
      { path: `/repos/acme/app/git/ref/heads/${CAPTURES_BRANCH}`, respond: { json: { object: { sha: "p1" } } } },
      { path: "/repos/acme/app/git/commits/p1", respond: { json: { tree: { sha: "tree1" } } } },
      { method: "POST", path: "/repos/acme/app/git/trees", respond: { json: { sha: "t1" } } },
      { method: "POST", path: "/repos/acme/app/git/commits", respond: { json: { sha: "c1" } } },
      { method: "PATCH", path: `/repos/acme/app/git/refs/heads/${CAPTURES_BRANCH}`, respond: { status: 409, text: "conflict" } },
    ]);
    await expect(api.uploadFile(42, await capture())).rejects.toThrow(/HTTP 409/);
  });
});

describe("GitHubApiImpl : CI déléguée à GitHub Actions", () => {
  it("jobLog et latestFinishedPipeline passent par le dépôt du projet", async () => {
    const { api, calls } = setup([
      { path: "/repos/acme/app/actions/jobs/5/logs", respond: { text: "2026-12-01T10:00:00.0000000Z hello" } },
      { path: "/repos/acme/app/actions/runs", respond: { json: { workflow_runs: [] } } },
    ]);
    expect(await api.jobLog(42, 5)).toBe("hello");
    expect(await api.latestFinishedPipeline(42, "main")).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(["/repos/acme/app/actions/jobs/5/logs", "/repos/acme/app/actions/runs"]);
  });
});
