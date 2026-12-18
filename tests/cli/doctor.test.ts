import { describe, expect, it } from "vitest";
import {
  checkClaudeInChrome,
  checkCustomizations,
  checkForgeConnection,
  chromeNativeHostDirs,
  parseGitVersion,
} from "../../src/cli/doctor.js";
import { GlabAuthError, staticToken, type TokenProvider } from "../../src/gitlab/glab-auth.js";
import { ConfigSchema } from "../../src/config/schema.js";
import { createForgeDiscovery } from "../../src/forge/discovery.js";
import { fakeFetch, type FakeRoute } from "../helpers/fake-fetch.js";

describe("parseGitVersion", () => {
  it("lit majeure et mineure", () => {
    expect(parseGitVersion("git version 2.43.0")).toEqual([2, 43]);
    expect(parseGitVersion("git version 2.29.2 (Apple Git-128)")).toEqual([2, 29]);
    expect(parseGitVersion("n/a")).toBeNull();
  });
});

describe("checkForgeConnection sur GitLab (ADR, amendements 1 et 2)", () => {
  const status = { mode: "labels", inProgress: "a", inReview: "b", blocked: "c" };
  const projectCfg = (id: number, name: string) => ({
    name,
    id,
    path: `grp/${name}`,
    httpUrl: `https://gitlab.example.com/grp/${name}.git`,
    status,
  });
  const config = (projects: object[]) =>
    ConfigSchema.parse({ forge: { url: "https://gitlab.example.com", username: "olivier", userId: 5 }, projects });

  function run(
    cfg: ReturnType<typeof config>,
    routes: FakeRoute[],
    token: TokenProvider = staticToken("glab-tok", "connexion glab (gitlab.example.com)"),
  ) {
    const ff = fakeFetch(routes);
    return checkForgeConnection(cfg, token, (t) =>
      createForgeDiscovery("gitlab", "https://gitlab.example.com", t, { fetch: ff.fetch, sleep: async () => {}, retryDelayMs: 1 }),
    );
  }

  it("glab non connecté : un seul échec explicite, rien d'autre n'est vérifié", async () => {
    const notLogged: TokenProvider = {
      label: "connexion glab (gitlab.example.com)",
      get: async () => {
        throw new GlabAuthError(
          "glab n'est pas connecté à gitlab.example.com : lance `glab auth login --hostname gitlab.example.com`, puis relance.",
        );
      },
      refresh: async () => "",
    };
    const lines = await run(config([projectCfg(42, "app")]), [], notLogged);
    expect(lines).toEqual([{ level: "fail", msg: expect.stringMatching(/glab auth login --hostname gitlab\.example\.com/) }]);
  });

  it("jeton de projet (bot) : pas de comparaison à l'utilisateur, projet accessible et scope api vérifiés", async () => {
    const lines = await run(config([projectCfg(42, "app")]), [
      { path: "/user", respond: { status: 404, json: {} } },
      { path: "/projects/42", respond: { json: { id: 42 } } },
      { path: "/personal_access_tokens/self", respond: { json: { scopes: ["api"] } } },
    ]);
    expect(lines).toEqual([
      { level: "ok", msg: "connexion glab (gitlab.example.com) : connecté" },
      { level: "ok", msg: "glab utilise un jeton de projet (bot) : utilisateur non comparé, MR assignées à @olivier" },
      { level: "ok", msg: "app : projet accessible, scope « api » présent" },
    ]);
  });

  it("scope api manquant, projet inaccessible, scopes illisibles", async () => {
    const lines = await run(config([projectCfg(42, "app"), projectCfg(43, "web")]), [
      { path: "/user", respond: { json: { id: 5, username: "olivier", name: "O" } } },
      { path: "/projects/42", respond: { json: { id: 42 } } },
      { path: "/personal_access_tokens/self", respond: { json: { scopes: ["read_api"] } } },
    ]);
    expect(lines.map((l) => l.level)).toEqual(["ok", "ok", "fail", "fail"]);
    expect(lines[2]?.msg).toMatch(/app : le jeton glab n'a pas le scope « api » \(scopes : read_api\)/);
    expect(lines[3]?.msg).toMatch(/web : projet grp\/web inaccessible avec la connexion glab \(HTTP 404\)/);

    const oauth = await run(config([projectCfg(42, "app")]), [
      { path: "/user", respond: { json: { id: 5, username: "olivier", name: "O" } } },
      { path: "/projects/42", respond: { json: { id: 42 } } },
    ]);
    expect(oauth.at(-1)).toEqual({ level: "warn", msg: "app : projet accessible, scope « api » non vérifiable (connexion OAuth ?)" });
  });

  it("glab connecté avec le compte d'un autre utilisateur : avertissement", async () => {
    const lines = await run(config([]), [{ path: "/user", respond: { json: { id: 9, username: "bob", name: "Bob" } } }]);
    expect(lines.at(-1)).toEqual({
      level: "warn",
      msg: "glab est connecté en tant que bob (id 9), différent de la config (olivier, id 5)",
    });
  });
});

describe("checkForgeConnection sur GitHub (ADR, amendement 12)", () => {
  const projectCfg = (id: number, name: string) => ({
    name,
    id,
    path: `acme/${name}`,
    httpUrl: `https://github.com/acme/${name}.git`,
    status: { mode: "labels", inProgress: "a", inReview: "b", blocked: "c" },
  });
  const config = (projects: object[]) => ConfigSchema.parse({ forge: { kind: "github", username: "olivier", userId: 5 }, projects });

  function run(cfg: ReturnType<typeof config>, routes: FakeRoute[]) {
    const ff = fakeFetch(routes);
    return checkForgeConnection(cfg, staticToken("gho_test", "connexion gh (github.com)"), (t) =>
      createForgeDiscovery("github", "https://github.com", t, { fetch: ff.fetch, sleep: async () => {}, retryDelayMs: 1 }),
    );
  }
  const repo = (id: number, permissions: object = { push: true }) => ({
    id,
    name: `r${id}`,
    full_name: `acme/r${id}`,
    clone_url: `https://github.com/acme/r${id}.git`,
    html_url: `https://github.com/acme/r${id}`,
    default_branch: "main",
    permissions,
  });

  it("scopes repo et workflow, droit de pousser : tout est vert", async () => {
    const lines = await run(config([projectCfg(1, "app")]), [
      { path: "/user", respond: { json: { id: 5, login: "olivier", name: "O" } } },
      { path: "/repositories/1", respond: { json: repo(1), headers: { "x-oauth-scopes": "gist, read:org, repo, workflow" } } },
    ]);
    expect(lines).toEqual([
      { level: "ok", msg: "connexion gh (github.com) : connecté" },
      { level: "ok", msg: "gh est connecté en tant que @olivier" },
      { level: "ok", msg: "app : dépôt accessible, scopes « repo » et « workflow » présents" },
    ]);
  });

  it("scope workflow absent : avertissement ; repo absent, pas de droit de pousser, dépôt inaccessible : échec", async () => {
    const lines = await run(config([projectCfg(1, "app"), projectCfg(2, "web"), projectCfg(3, "doc"), projectCfg(4, "api")]), [
      { path: "/user", respond: { json: { id: 5, login: "olivier" } } },
      { path: "/repositories/1", respond: { json: repo(1), headers: { "x-oauth-scopes": "repo" } } },
      { path: "/repositories/2", respond: { json: repo(2), headers: { "x-oauth-scopes": "read:org" } } },
      { path: "/repositories/3", respond: { json: repo(3, { push: false, pull: true }), headers: { "x-oauth-scopes": "repo, workflow" } } },
    ]);
    expect(lines.slice(2).map((l) => l.level)).toEqual(["warn", "fail", "fail", "fail"]);
    expect(lines[2]?.msg).toMatch(/app : .*scope « workflow » absent.*gh auth refresh -s workflow/);
    expect(lines[3]?.msg).toMatch(/web : le jeton gh n'a pas le scope « repo » \(scopes : read:org\)/);
    expect(lines[4]?.msg).toMatch(/doc : le compte gh ne peut pas pousser sur acme\/doc/);
    expect(lines[5]?.msg).toMatch(/api : dépôt acme\/api inaccessible avec la connexion gh \(HTTP 404\)/);
  });

  it("jeton à grain fin (pas d'en-tête de scopes) : avertissement ; jeton d'application : utilisateur non comparé", async () => {
    const lines = await run(config([projectCfg(1, "app")]), [
      { path: "/user", respond: { status: 403, json: { message: "Resource not accessible by integration" } } },
      { path: "/repositories/1", respond: { json: repo(1) } },
    ]);
    expect(lines[1]).toEqual({
      level: "ok",
      msg: "gh utilise un jeton sans utilisateur (GitHub App) : utilisateur non comparé, PR assignées à @olivier",
    });
    expect(lines[2]).toMatchObject({ level: "warn", msg: expect.stringMatching(/scopes non vérifiables/) });
  });

  it("jeton refusé : un seul échec explicite après la connexion", async () => {
    const lines = await run(config([projectCfg(1, "app")]), [
      { path: "/user", respond: { status: 401, json: { message: "Bad credentials" } } },
    ]);
    expect(lines.at(-1)).toEqual({ level: "fail", msg: expect.stringMatching(/Jeton GitHub refusé.*gh auth login/) });
    expect(lines).toHaveLength(2);
  });
});

describe("checkClaudeInChrome (ADR, amendement 4)", () => {
  const cfg = (chrome: Record<string, unknown> = {}) => ConfigSchema.parse({ forge: { username: "o", userId: 1 }, chrome });
  const HOME = "/Users/dev";
  const manifest = `${chromeNativeHostDirs(HOME)[0]}/com.anthropic.claude_code_browser_extension.json`;

  it("extension reliée : ok, avec les phases concernées", () => {
    const line = checkClaudeInChrome(cfg(), HOME, (p) => p === manifest);
    expect(line.level).toBe("ok");
    expect(line.msg).toContain("ui-captures, review");
  });
  it("extension absente : avertissement, pas un échec", () => {
    const line = checkClaudeInChrome(cfg(), HOME, () => false);
    expect(line.level).toBe("warn");
    expect(line.msg).toContain("claude --chrome");
  });
  it("désactivé : rien à vérifier", () => {
    expect(checkClaudeInChrome(cfg({ enabled: false }), HOME, () => false)).toEqual({
      level: "ok",
      msg: "Claude in Chrome désactivé (chrome.enabled)",
    });
    expect(checkClaudeInChrome(cfg({ phases: [] }), HOME, () => false).level).toBe("ok");
  });
});

describe("checkCustomizations", () => {
  it("plugins actifs, plugins écartés et copies dépassées", () => {
    const set = {
      plugins: [{ id: "acme" }],
      errors: [{ entry: "casse", message: "sprintsaver-plugin.yaml absent" }],
    } as unknown as Parameters<typeof checkCustomizations>[0];
    const lines = checkCustomizations(set, [
      { layer: "user", rel: "phases/review/SKILL.md", mode: "replace", outdated: true },
      { layer: "user", rel: "projects/demo.md", mode: "append", outdated: false },
    ]);
    expect(lines.map((l) => l.level)).toEqual(["ok", "warn", "warn"]);
    expect(lines[1]?.msg).toContain("casse");
    expect(lines[2]?.msg).toContain("phases/review/SKILL.md");
  });
});
