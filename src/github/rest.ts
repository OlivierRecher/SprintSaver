/**
 * Client HTTP GitHub typé (REST + GraphQL), sur le client commun aux forges (`forge/http.ts` : retry, relecture du
 * jeton sur un 401, jeton absent des messages).
 * - Adresses : github.com → `https://api.github.com` ; GitHub Enterprise Cloud avec résidence des données
 *   (`<sous-domaine>.ghe.com`) → `https://api.<sous-domaine>.ghe.com` ; GitHub Enterprise Server → `<instance>/api/v3`
 *   et `<instance>/api/graphql`.
 * - Auth : `Authorization: Bearer <jeton gh>`, API versionnée (`X-GitHub-Api-Version`).
 * - Limites de débit : un 403/429 avec `retry-after` ou `x-ratelimit-remaining: 0` est rejoué après l'attente
 *   demandée (plafonnée), comme un 429.
 * - Pagination par l'en-tête `Link` (`rel="next"`).
 */
import type { TokenProvider } from "../forge/auth.js";
import { buildQuery, HttpClient, HttpError, type HttpDeps, type Query } from "../forge/http.js";

export const GITHUB_API_VERSION = "2022-11-28";
/**
 * Attente maximale avant de rejouer une requête limitée en débit : une attente demandée plus longue est ramenée à ce
 * plafond. Si la limite persiste après les nouvelles tentatives du client, l'erreur remonte.
 */
const MAX_RATE_LIMIT_WAIT_MS = 60_000;

export class GitHubHttpError extends HttpError {
  constructor(message: string, method: string, path: string, status: number) {
    super(message, method, path, status);
    this.name = "GitHubHttpError";
  }
}

export class GitHubGraphQLError extends Error {
  constructor(
    message: string,
    readonly errors: { message: string; type?: string }[],
  ) {
    super(message);
    this.name = "GitHubGraphQLError";
  }
}

export interface GitHubEndpoints {
  /** Adresse web de l'instance, sans `/` final (https://github.com). */
  webUrl: string;
  /** Racine de l'API REST. */
  apiUrl: string;
  graphqlUrl: string;
}

/** Adresses web, REST et GraphQL d'une instance GitHub à partir de son adresse web (ou de celle de son API). */
export function githubEndpoints(url: string): GitHubEndpoints {
  const u = new URL(url);
  const host = u.host.toLowerCase();
  if (host === "github.com" || host === "www.github.com" || host === "api.github.com") {
    return { webUrl: "https://github.com", apiUrl: "https://api.github.com", graphqlUrl: "https://api.github.com/graphql" };
  }
  const ghe = /^(?:api\.)?([a-z0-9-]+)\.ghe\.com$/.exec(host);
  if (ghe) {
    const api = `https://api.${ghe[1]}.ghe.com`;
    return { webUrl: `https://${ghe[1]}.ghe.com`, apiUrl: api, graphqlUrl: `${api}/graphql` };
  }
  const base = `${u.protocol}//${u.host}`;
  return { webUrl: base, apiUrl: `${base}/api/v3`, graphqlUrl: `${base}/api/graphql` };
}

/** URL `rel="next"` d'un en-tête `Link`, ou null. */
export function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (m) return m[1]!;
  }
  return null;
}

export class GitHubRest extends HttpClient {
  readonly endpoints: GitHubEndpoints;

  constructor(url: string, token: string | TokenProvider, deps: HttpDeps = {}) {
    const endpoints = githubEndpoints(url);
    super("GitHub", endpoints.apiUrl, token, deps);
    this.endpoints = endpoints;
  }

  get webUrl(): string {
    return this.endpoints.webUrl;
  }

  protected headers(token: string): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    };
  }

  protected makeError(message: string, method: string, path: string, status: number): HttpError {
    return new GitHubHttpError(message, method, path, status);
  }

  /** Limite primaire (`x-ratelimit-remaining: 0`) ou secondaire (`retry-after`) signalée sur un 403 ou un 429. */
  protected override rateLimitDelay(res: Response): number | null {
    if (res.status !== 403 && res.status !== 429) return null;
    const retryAfter = Number(res.headers.get("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, MAX_RATE_LIMIT_WAIT_MS);
    if (res.headers.get("x-ratelimit-remaining") === "0") {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const wait = Number.isFinite(reset) && reset > 0 ? reset * 1000 - this.now() : this.retryDelayMs;
      return Math.min(Math.max(wait, 1000), MAX_RATE_LIMIT_WAIT_MS);
    }
    return null;
  }

  delete<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("DELETE", path, body === undefined ? {} : { body });
  }

  /**
   * Pagination par l'en-tête `Link` (per_page=100). `pick` extrait les éléments d'une réponse enveloppée
   * (`{ total_count, workflow_runs: [...] }`) ; par défaut la réponse est le tableau.
   */
  async paginate<T>(path: string, query: Query = {}, maxPages = 20, pick?: (body: unknown) => T[]): Promise<T[]> {
    const all: T[] = [];
    let url: string | null = `${this.apiUrl}${path}${buildQuery({ per_page: 100, ...query })}`;
    for (let i = 0; url && i < maxPages; i++) {
      const res = await this.raw("GET", path, {}, url);
      const body = (await res.json()) as unknown;
      all.push(...(pick ? pick(body) : (body as T[])));
      url = nextLink(res.headers.get("link"));
    }
    return all;
  }

  /** Requête GraphQL ; lève GitHubGraphQLError si `errors` au niveau racine. */
  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await this.raw("POST", "/graphql", { body: { query, variables } }, this.endpoints.graphqlUrl);
    const json = (await res.json()) as { data?: T; errors?: { message: string; type?: string }[] };
    if (json.errors?.length) {
      throw new GitHubGraphQLError(`GitHub GraphQL : ${json.errors.map((e) => e.message).join(" ; ")}`, json.errors);
    }
    if (json.data === undefined || json.data === null) throw new GitHubGraphQLError("GitHub GraphQL : réponse sans data", []);
    return json.data;
  }
}

export function createGitHubRest(url: string, token: string | TokenProvider, deps?: HttpDeps): GitHubRest {
  return new GitHubRest(url, token, deps);
}
