import { describe, expect, it } from "vitest";
import type { TokenProvider } from "../../src/forge/auth.js";
import { GITHUB_API_VERSION, GitHubGraphQLError, GitHubHttpError, GitHubRest, githubEndpoints, nextLink } from "../../src/github/rest.js";
import { fakeFetch, type FakeRoute } from "../helpers/fake-fetch.js";

const TOKEN = "gho_SECRET";

function setup(routes: FakeRoute[], opts: { url?: string; now?: number; token?: string | TokenProvider } = {}) {
  const ff = fakeFetch(routes);
  const sleeps: number[] = [];
  const rest = new GitHubRest(opts.url ?? "https://github.com", opts.token ?? TOKEN, {
    fetch: ff.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => opts.now ?? 0,
    retryDelayMs: 5,
  });
  return { rest, calls: ff.calls, sleeps };
}

describe("githubEndpoints", () => {
  it("github.com, www.github.com et api.github.com : API publique", () => {
    const expected = { webUrl: "https://github.com", apiUrl: "https://api.github.com", graphqlUrl: "https://api.github.com/graphql" };
    expect(githubEndpoints("https://github.com")).toEqual(expected);
    expect(githubEndpoints("https://www.github.com/acme/app")).toEqual(expected);
    expect(githubEndpoints("https://API.GitHub.com/")).toEqual(expected);
  });

  it("GitHub Enterprise Cloud avec résidence des données : api.<sous-domaine>.ghe.com", () => {
    const expected = { webUrl: "https://acme.ghe.com", apiUrl: "https://api.acme.ghe.com", graphqlUrl: "https://api.acme.ghe.com/graphql" };
    expect(githubEndpoints("https://acme.ghe.com/")).toEqual(expected);
    expect(githubEndpoints("https://api.acme.ghe.com")).toEqual(expected);
  });

  it("GitHub Enterprise Server : /api/v3 et /api/graphql sur l'hôte de l'instance, port compris", () => {
    expect(githubEndpoints("https://ghe.example.com/acme/app")).toEqual({
      webUrl: "https://ghe.example.com",
      apiUrl: "https://ghe.example.com/api/v3",
      graphqlUrl: "https://ghe.example.com/api/graphql",
    });
    expect(githubEndpoints("http://ghe.local:8080").apiUrl).toBe("http://ghe.local:8080/api/v3");
  });
});

describe("nextLink", () => {
  it("rend l'URL rel=next de l'en-tête Link, quel que soit l'ordre", () => {
    const link =
      '<https://api.github.com/repositories/1/issues?page=1>; rel="prev", <https://api.github.com/repositories/1/issues?page=3>; rel="next", ' +
      '<https://api.github.com/repositories/1/issues?page=9>; rel="last"';
    expect(nextLink(link)).toBe("https://api.github.com/repositories/1/issues?page=3");
  });

  it("null sans en-tête ou sans page suivante", () => {
    expect(nextLink(null)).toBeNull();
    expect(nextLink("")).toBeNull();
    expect(nextLink('<https://api.github.com/x?page=1>; rel="first", <https://api.github.com/x?page=2>; rel="prev"')).toBeNull();
  });
});

describe("GitHubRest : en-têtes et erreurs", () => {
  it("envoie le jeton en Bearer, l'en-tête Accept GitHub et la version d'API", async () => {
    const { rest, calls } = setup([{ path: "/user", respond: { json: { login: "me" } } }]);
    expect(await rest.get("/user")).toEqual({ login: "me" });
    expect(calls[0]!.url).toBe("https://api.github.com/user");
    expect(calls[0]!.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    });
    expect(rest.webUrl).toBe("https://github.com");
  });

  it("GitHub Enterprise Server : requêtes REST sous /api/v3", async () => {
    const { rest, calls } = setup([{ path: "/api/v3/user", respond: { json: { login: "me" } } }], { url: "https://ghe.example.com" });
    await rest.get("/user");
    expect(calls[0]!.url).toBe("https://ghe.example.com/api/v3/user");
  });

  it("erreur HTTP : GitHubHttpError avec le statut, sans le jeton dans le message", async () => {
    const { rest } = setup([{ path: "/repos/acme/app", respond: { status: 404, text: `Not Found ${TOKEN}` } }]);
    const err = await rest.get("/repos/acme/app").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubHttpError);
    expect((err as GitHubHttpError).status).toBe(404);
    expect((err as Error).message).toMatch(/^GitHub GET \/repos\/acme\/app → HTTP 404/);
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it("401 : relit le jeton de la CLI une fois et rejoue avec le nouveau jeton", async () => {
    let refreshes = 0;
    const token: TokenProvider = {
      label: "connexion gh (github.com)",
      get: async () => "gho_old",
      refresh: async () => {
        refreshes++;
        return "gho_new";
      },
    };
    const { rest, calls } = setup(
      [
        {
          path: "/user",
          respond: (req) =>
            req.headers.Authorization === "Bearer gho_new" ? { json: { login: "me" } } : { status: 401, text: "Bad credentials" },
        },
      ],
      { token },
    );
    expect(await rest.get("/user")).toEqual({ login: "me" });
    expect(calls.map((c) => c.headers.Authorization)).toEqual(["Bearer gho_old", "Bearer gho_new"]);
    expect(refreshes).toBe(1);
  });

  it("delete : DELETE avec ou sans corps", async () => {
    const { rest, calls } = setup([{ method: "DELETE", path: /^\/repos\/acme\/app\//, respond: { status: 204 } }]);
    await rest.delete("/repos/acme/app/issues/1/labels/bug");
    await rest.delete("/repos/acme/app/issues/1/assignees", { assignees: ["me"] });
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ["DELETE", undefined],
      ["DELETE", { assignees: ["me"] }],
    ]);
  });
});

describe("GitHubRest : limites de débit", () => {
  it("403 avec retry-after : attend le délai demandé puis rejoue, même un POST", async () => {
    let n = 0;
    const { rest, calls, sleeps } = setup([
      {
        method: "POST",
        path: "/repos/acme/app/issues/1/comments",
        respond: () => (++n === 1 ? { status: 403, headers: { "retry-after": "3" }, text: "secondary rate limit" } : { json: { id: 9 } }),
      },
    ]);
    expect(await rest.post("/repos/acme/app/issues/1/comments", { body: "hi" })).toEqual({ id: 9 });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([3000]);
  });

  it("x-ratelimit-remaining à 0 : attend jusqu'à x-ratelimit-reset (au moins 1 s)", async () => {
    let n = 0;
    const now = 1_000_000_000_000;
    const { rest, sleeps } = setup(
      [
        {
          path: "/user",
          respond: () =>
            ++n === 1
              ? { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 20) } }
              : n === 2
                ? { status: 429, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 - 5) } }
                : { json: { login: "me" } },
        },
      ],
      { now },
    );
    await rest.get("/user");
    expect(sleeps).toEqual([20_000, 1000]);
  });

  it("attente plafonnée à 60 s, puis l'erreur remonte après deux nouvelles tentatives", async () => {
    const { rest, calls, sleeps } = setup([
      { path: "/user", respond: { status: 403, headers: { "retry-after": "3600" }, text: "limited" } },
    ]);
    const err = await rest.get("/user").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubHttpError);
    expect((err as GitHubHttpError).status).toBe(403);
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([60_000, 60_000]);
  });

  it("403 d'autorisation (quota non épuisé) : ni attente ni nouvelle tentative", async () => {
    const { rest, calls, sleeps } = setup([
      { path: "/repos/acme/app", respond: { status: 403, headers: { "x-ratelimit-remaining": "4999" }, text: "Resource not accessible" } },
    ]);
    await expect(rest.get("/repos/acme/app")).rejects.toThrow(/HTTP 403/);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("429 sans en-tête de limite : backoff linéaire du client", async () => {
    let n = 0;
    const { rest, sleeps } = setup([{ path: "/user", respond: () => (++n < 3 ? { status: 429 } : { json: {} }) }]);
    await rest.get("/user");
    expect(sleeps).toEqual([5, 10]);
  });
});

describe("GitHubRest.paginate", () => {
  it("suit l'en-tête Link (per_page=100 et paramètres sur la première page) et concatène les pages", async () => {
    const { rest, calls } = setup([
      {
        path: "/repos/acme/app/labels",
        respond: (req) =>
          req.query.get("page") === "2"
            ? { json: [{ name: "c" }] }
            : {
                json: [{ name: "a" }, { name: "b" }],
                headers: { link: '<https://api.github.com/repos/acme/app/labels?page=2>; rel="next"' },
              },
      },
    ]);
    expect((await rest.paginate<{ name: string }>("/repos/acme/app/labels", { sort: "name" })).map((l) => l.name)).toEqual(["a", "b", "c"]);
    expect(calls[0]!.query.get("per_page")).toBe("100");
    expect(calls[0]!.query.get("sort")).toBe("name");
    expect(calls[1]!.url).toBe("https://api.github.com/repos/acme/app/labels?page=2");
  });

  it("s'arrête à maxPages et extrait une réponse enveloppée avec pick", async () => {
    const { rest, calls } = setup([
      {
        path: "/repos/acme/app/actions/runs",
        respond: (req) => {
          const page = Number(req.query.get("page") ?? "1");
          return {
            json: { total_count: 99, workflow_runs: [{ id: page }] },
            headers: { link: `<https://api.github.com/repos/acme/app/actions/runs?page=${page + 1}>; rel="next"` },
          };
        },
      },
    ]);
    const runs = await rest.paginate<{ id: number }>(
      "/repos/acme/app/actions/runs",
      {},
      2,
      (b) => (b as { workflow_runs: { id: number }[] }).workflow_runs,
    );
    expect(runs).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls).toHaveLength(2);
  });
});

describe("GitHubRest.graphql", () => {
  it("POST sur l'adresse GraphQL avec query et variables ; rend data", async () => {
    const { rest, calls } = setup([{ method: "POST", path: "/graphql", respond: { json: { data: { viewer: { login: "me" } } } } }]);
    expect(await rest.graphql("query { viewer { login } }", { a: 1 })).toEqual({ viewer: { login: "me" } });
    expect(calls[0]).toMatchObject({
      url: "https://api.github.com/graphql",
      body: { query: "query { viewer { login } }", variables: { a: 1 } },
    });
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("GitHub Enterprise Server : /api/graphql", async () => {
    const { rest, calls } = setup([{ method: "POST", path: "/api/graphql", respond: { json: { data: {} } } }], {
      url: "https://ghe.example.com",
    });
    await rest.graphql("query { viewer { login } }");
    expect(calls[0]!.url).toBe("https://ghe.example.com/api/graphql");
  });

  it("erreurs racine : GitHubGraphQLError avec les messages et les erreurs brutes", async () => {
    const errors = [{ message: "Could not resolve to a PullRequest", type: "NOT_FOUND" }, { message: "Something else" }];
    const { rest } = setup([{ method: "POST", path: "/graphql", respond: { json: { data: null, errors } } }]);
    const err = await rest.graphql("query { x }").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubGraphQLError);
    expect((err as Error).message).toBe("GitHub GraphQL : Could not resolve to a PullRequest ; Something else");
    expect((err as GitHubGraphQLError).errors).toEqual(errors);
  });

  it("réponse sans data ni erreur : GitHubGraphQLError", async () => {
    const { rest } = setup([{ method: "POST", path: "/graphql", respond: { json: {} } }]);
    await expect(rest.graphql("query { x }")).rejects.toThrow(/réponse sans data/);
  });
});
