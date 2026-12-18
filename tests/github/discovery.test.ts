import { describe, expect, it } from "vitest";
import type { FetchFn } from "../../src/forge/http.js";
import {
  analyseGitHubRepo,
  checkGitHubRepoAccess,
  createGitHubLabel,
  findGitHubUser,
  getGitHubCiConfig,
  getGitHubIdentity,
  getGitHubRepo,
  githubRepoFromPath,
  listGitHubLabels,
  listGitHubRepos,
  readGitHubFile,
  resolveGitHubBase,
} from "../../src/github/discovery.js";
import { GitHubHttpError, GitHubRest } from "../../src/github/rest.js";
import { InvalidTokenError } from "../../src/gitlab/discovery.js";
import { fakeFetch, type FakeRoute } from "../helpers/fake-fetch.js";

function rest(routes: FakeRoute[], fetchFn?: FetchFn) {
  const ff = fakeFetch(routes);
  return {
    rest: new GitHubRest("https://github.com", "gho_test", { fetch: fetchFn ?? ff.fetch, sleep: async () => {}, retryDelayMs: 1 }),
    calls: ff.calls,
  };
}

const rawRepo = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  name: `r${id}`,
  full_name: `acme/r${id}`,
  clone_url: `https://github.com/acme/r${id}.git`,
  html_url: `https://github.com/acme/r${id}`,
  default_branch: "develop",
  ...extra,
});

describe("getGitHubIdentity", () => {
  it("compte personnel : login, nom (le login à défaut), email absent s'il est vide", async () => {
    const { rest: r } = rest([{ path: "/user", respond: { json: { id: 5, login: "octo", name: "", email: null, type: "User" } } }]);
    expect(await getGitHubIdentity(r)).toEqual({ kind: "personal", user: { id: 5, username: "octo", name: "octo", email: undefined } });
  });

  it("jeton sans utilisateur (bot, 403, 404) : identité de projet", async () => {
    for (const respond of [
      { json: { id: 1, login: "app[bot]", type: "Bot" } },
      { status: 403, text: "Resource not accessible" },
      { status: 404 },
    ]) {
      const { rest: r } = rest([{ path: "/user", respond }]);
      expect(await getGitHubIdentity(r)).toEqual({ kind: "project" });
    }
  });

  it("jeton refusé (401) : InvalidTokenError avec la commande de reconnexion gh", async () => {
    const { rest: r } = rest([{ path: "/user", respond: { status: 401, text: "Bad credentials" } }]);
    const err = await getGitHubIdentity(r).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidTokenError);
    expect((err as Error).message).toMatch(/Jeton GitHub refusé.*gh auth login/);
  });
});

describe("findGitHubUser", () => {
  it("login sans @ ni espaces ; inconnu (404) → null ; vide → null sans appel", async () => {
    const { rest: r, calls } = rest([
      { path: "/users/octo", respond: { json: { id: 9, login: "octo", name: "Octo Cat", email: "o@example.com" } } },
      { path: "/users/ghost", respond: { status: 404 } },
    ]);
    expect(await findGitHubUser(r, " @octo ")).toEqual({ id: 9, username: "octo", name: "Octo Cat", email: "o@example.com" });
    expect(await findGitHubUser(r, "ghost")).toBeNull();
    expect(await findGitHubUser(r, " @ ")).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("jeton refusé : InvalidTokenError", async () => {
    const { rest: r } = rest([{ path: "/users/octo", respond: { status: 401 } }]);
    await expect(findGitHubUser(r, "octo")).rejects.toBeInstanceOf(InvalidTokenError);
  });
});

describe("dépôts", () => {
  it("listGitHubRepos : dépôts du compte (propriétaire, collaborateur, organisation), archivés exclus", async () => {
    const { rest: r, calls } = rest([
      { path: "/user/repos", respond: { json: [rawRepo(1), rawRepo(2, { archived: true }), rawRepo(3, { default_branch: null })] } },
    ]);
    expect(await listGitHubRepos(r)).toEqual([
      {
        forge: "github",
        id: 1,
        name: "r1",
        pathWithNamespace: "acme/r1",
        httpUrl: "https://github.com/acme/r1.git",
        webUrl: "https://github.com/acme/r1",
        defaultBranch: "develop",
      },
      expect.objectContaining({ id: 3, defaultBranch: "main" }),
    ]);
    expect(calls[0]!.query.get("affiliation")).toBe("owner,collaborator,organization_member");
  });

  it("listGitHubRepos : jeton refusé → InvalidTokenError", async () => {
    const { rest: r } = rest([{ path: "/user/repos", respond: { status: 401 } }]);
    await expect(listGitHubRepos(r)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("getGitHubRepo : par id, ou par chemin (barres et .git retirés)", async () => {
    const { rest: r, calls } = rest([
      { path: "/repositories/7", respond: { json: rawRepo(7) } },
      { path: "/repos/acme/r8", respond: { json: rawRepo(8) } },
    ]);
    expect((await getGitHubRepo(r, 7)).pathWithNamespace).toBe("acme/r7");
    expect((await getGitHubRepo(r, "/acme/r8.git/")).id).toBe(8);
    expect(calls.map((c) => c.path)).toEqual(["/repositories/7", "/repos/acme/r8"]);
  });
});

describe("labels", () => {
  it("listGitHubLabels : couleur préfixée de #", async () => {
    const { rest: r } = rest([{ path: "/repos/acme/app/labels", respond: { json: [{ name: "auto::ready", color: "0e8a16" }] } }]);
    expect(await listGitHubLabels(r, "acme/app")).toEqual([{ name: "auto::ready", color: "#0e8a16" }]);
  });

  it("createGitHubLabel : couleur sans #, description bornée à 100 caractères ; déjà existant → false", async () => {
    let n = 0;
    const { rest: r, calls } = rest([
      {
        method: "POST",
        path: "/repos/acme/app/labels",
        respond: () =>
          ++n === 1
            ? { status: 201, json: {} }
            : {
                status: 422,
                json: { message: "Validation Failed", errors: [{ resource: "Label", code: "already_exists", field: "name" }] },
              },
      },
    ]);
    expect(await createGitHubLabel(r, "acme/app", "auto::ready", "#0E8A16", "x".repeat(150))).toBe(true);
    expect(calls[0]!.body).toEqual({ name: "auto::ready", color: "0E8A16", description: "x".repeat(100) });
    expect(await createGitHubLabel(r, "acme/app", "auto::ready", "0E8A16")).toBe(false);
    expect(calls[1]!.body).toEqual({ name: "auto::ready", color: "0E8A16" });
  });

  it("createGitHubLabel : autre erreur de validation → levée", async () => {
    const { rest: r } = rest([
      {
        method: "POST",
        path: "/repos/acme/app/labels",
        respond: { status: 422, json: { message: "Validation Failed", errors: [{ code: "invalid", field: "color" }] } },
      },
    ]);
    await expect(createGitHubLabel(r, "acme/app", "x", "zzz")).rejects.toBeInstanceOf(GitHubHttpError);
  });
});

describe("fichiers et workflows", () => {
  it("readGitHubFile : contenu brut (chemin encodé, ref) ; absent → null", async () => {
    const { rest: r, calls } = rest([
      { path: "/repos/acme/app/contents/docs/mon fichier.md", respond: { text: "# Titre\n" } },
      { path: "/repos/acme/app/contents/absent.md", respond: { status: 404 } },
    ]);
    expect(await readGitHubFile(r, "acme/app", "docs/mon fichier.md", "main")).toBe("# Titre\n");
    expect(calls[0]!.url).toBe("https://api.github.com/repos/acme/app/contents/docs/mon%20fichier.md?ref=main");
    expect(calls[0]!.headers.Accept).toBe("application/vnd.github.raw+json");
    expect(await readGitHubFile(r, "acme/app", "absent.md", "main")).toBeNull();
  });

  it("getGitHubCiConfig : workflows YAML concaténés dans l'ordre des chemins, un en-tête par fichier", async () => {
    const { rest: r } = rest([
      {
        path: "/repos/acme/app/contents/.github/workflows",
        respond: {
          json: [
            { name: "release.yaml", path: ".github/workflows/release.yaml", type: "file" },
            { name: "ci.yml", path: ".github/workflows/ci.yml", type: "file" },
            { name: "README.md", path: ".github/workflows/README.md", type: "file" },
            { name: "shared", path: ".github/workflows/shared", type: "dir" },
          ],
        },
      },
      { path: "/repos/acme/app/contents/.github/workflows/ci.yml", respond: { text: "on: push\n\n" } },
      { path: "/repos/acme/app/contents/.github/workflows/release.yaml", respond: { text: "on: release\n" } },
    ]);
    expect(await getGitHubCiConfig(r, "acme/app", "main")).toEqual({
      source: "raw",
      yaml: "# ===== .github/workflows/ci.yml =====\non: push\n\n# ===== .github/workflows/release.yaml =====\non: release",
    });
  });

  it("getGitHubCiConfig : pas de dossier de workflows, ou aucun YAML → none", async () => {
    const none = { source: "none", yaml: "" };
    const missing = rest([{ path: "/repos/acme/app/contents/.github/workflows", respond: { status: 404 } }]);
    expect(await getGitHubCiConfig(missing.rest, "acme/app", "main")).toEqual(none);
    const empty = rest([
      {
        path: "/repos/acme/app/contents/.github/workflows",
        respond: { json: [{ name: "notes.txt", path: ".github/workflows/notes.txt", type: "file" }] },
      },
    ]);
    expect(await getGitHubCiConfig(empty.rest, "acme/app", "main")).toEqual(none);
  });

  it("analyseGitHubRepo : fichiers racine, pile détectée depuis package.json, workflows, .worktreeinclude", async () => {
    const { rest: r } = rest([
      {
        path: "/repos/acme/app/contents",
        respond: {
          json: ["package.json", "package-lock.json", ".github", ".worktreeinclude"].map((name) => ({
            name,
            path: name,
            type: name === ".github" ? "dir" : "file",
          })),
        },
      },
      { path: "/repos/acme/app/contents/package.json", respond: { text: JSON.stringify({ scripts: { test: "vitest", build: "tsc" } }) } },
      {
        path: "/repos/acme/app/contents/.github/workflows",
        respond: { json: [{ name: "ci.yml", path: ".github/workflows/ci.yml", type: "file" }] },
      },
    ]);
    const analysis = await analyseGitHubRepo(r, "acme/app", "main");
    expect(analysis).toMatchObject({
      rootFiles: ["package.json", "package-lock.json", ".github", ".worktreeinclude"],
      ciSource: "merge_request",
      hasCi: true,
      hasWorktreeInclude: true,
    });
    expect(analysis.stacks[0]).toMatchObject({ stack: "node", testCommand: "npm test" });
  });

  it("analyseGitHubRepo : sans dossier .github, pas de CI ni de lecture des workflows", async () => {
    const { rest: r, calls } = rest([
      { path: "/repos/acme/app/contents", respond: { json: [{ name: "go.mod", path: "go.mod", type: "file" }] } },
    ]);
    expect(await analyseGitHubRepo(r, "acme/app", "main")).toMatchObject({
      rootFiles: ["go.mod"],
      hasCi: false,
      hasWorktreeInclude: false,
    });
    expect(calls).toHaveLength(1);
  });
});

describe("checkGitHubRepoAccess", () => {
  it("droit de pousser par maintain ou admin ; sans permissions ni en-tête de scopes : inconnus", async () => {
    const { rest: r } = rest([
      {
        path: "/repositories/1",
        respond: { json: rawRepo(1, { permissions: { push: false, maintain: true } }), headers: { "x-oauth-scopes": "repo,  workflow," } },
      },
      { path: "/repositories/2", respond: { json: rawRepo(2, { permissions: { admin: true } }) } },
      { path: "/repositories/3", respond: { json: rawRepo(3) } },
    ]);
    expect(await checkGitHubRepoAccess(r, 1)).toEqual({ accessible: true, scopes: ["repo", "workflow"], canPush: true });
    expect(await checkGitHubRepoAccess(r, 2)).toEqual({ accessible: true, canPush: true });
    expect(await checkGitHubRepoAccess(r, 3)).toEqual({ accessible: true });
  });

  it("dépôt inaccessible : statut HTTP ; erreur réseau : levée", async () => {
    const { rest: r } = rest([{ path: "/repositories/4", respond: { status: 401 } }]);
    expect(await checkGitHubRepoAccess(r, 4)).toEqual({ accessible: false, status: 401 });

    const offline = rest([], async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    });
    await expect(checkGitHubRepoAccess(offline.rest, 4)).rejects.toThrow(/erreur réseau.*ECONNREFUSED/);
  });
});

describe("resolveGitHubBase et githubRepoFromPath", () => {
  it("URL d'un dépôt ou d'une de ses pages : instance et owner/repo", () => {
    expect(resolveGitHubBase("https://github.com/acme/app/issues/12")).toEqual({ base: "https://github.com", projectPath: "acme/app" });
    expect(resolveGitHubBase(" https://www.github.com/acme/app.git ")).toEqual({ base: "https://github.com", projectPath: "acme/app" });
    expect(resolveGitHubBase("https://acme.ghe.com/team/svc/pull/3")).toEqual({ base: "https://acme.ghe.com", projectPath: "team/svc" });
    expect(resolveGitHubBase("https://ghe.example.com/team/svc")).toEqual({ base: "https://ghe.example.com", projectPath: "team/svc" });
  });

  it("adresse d'instance ou d'API : pas de dépôt", () => {
    expect(resolveGitHubBase("https://github.com")).toEqual({ base: "https://github.com" });
    expect(resolveGitHubBase("https://github.com/acme")).toEqual({ base: "https://github.com" });
    expect(resolveGitHubBase("https://api.github.com/repos/acme/app")).toEqual({ base: "https://github.com" });
    expect(resolveGitHubBase("https://ghe.example.com/api/v3")).toEqual({ base: "https://ghe.example.com" });
  });

  it("githubRepoFromPath : deux premiers segments, .git retiré, chemin décodé", () => {
    expect(githubRepoFromPath("/acme/app.git")).toBe("acme/app");
    expect(githubRepoFromPath("/acme/my%2Dapp/tree/main")).toBe("acme/my-app");
    expect(githubRepoFromPath("/acme")).toBeUndefined();
    expect(githubRepoFromPath("/")).toBeUndefined();
  });
});
