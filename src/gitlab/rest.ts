/**
 * Petit client HTTP GitLab typé (REST v4 + GraphQL), sur le client commun aux forges (`forge/http.ts` : retry, relecture
 * du jeton sur un 401, jeton absent des messages).
 * - Auth : jeton de la connexion glab en `Authorization: Bearer`, ou `PRIVATE-TOKEN` pour un jeton fixe (tests).
 * - Pagination offset (`x-next-page`).
 */
import type { TokenProvider } from "../forge/auth.js";
import { HttpClient, HttpError, type HttpDeps, type Query } from "../forge/http.js";

export {
  buildQuery,
  defaultSleep,
  networkErrorCode,
  type FetchFn,
  type HttpDeps,
  type Query,
  type QueryValue,
  type RequestOptions,
  type SleepFn,
} from "../forge/http.js";

export class GitLabHttpError extends HttpError {
  constructor(message: string, method: string, path: string, status: number) {
    super(message, method, path, status);
    this.name = "GitLabHttpError";
  }
}

export class GitLabGraphQLError extends Error {
  constructor(
    message: string,
    readonly errors: string[],
  ) {
    super(message);
    this.name = "GitLabGraphQLError";
  }
}

export class GitLabRest extends HttpClient {
  readonly baseUrl: string;

  constructor(url: string, token: string | TokenProvider, deps: HttpDeps = {}) {
    const baseUrl = url.replace(/\/+$/, "");
    super("GitLab", `${baseUrl}/api/v4`, token, deps);
    this.baseUrl = baseUrl;
  }

  /** Un fournisseur (glab) envoie `Authorization: Bearer` ; une chaîne (tests) `PRIVATE-TOKEN`. */
  protected headers(token: string): Record<string, string> {
    return this.fixedToken
      ? { "PRIVATE-TOKEN": token, Accept: "application/json" }
      : { Authorization: `Bearer ${token}`, Accept: "application/json" };
  }

  protected makeError(message: string, method: string, path: string, status: number): HttpError {
    return new GitLabHttpError(message, method, path, status);
  }

  /** Pagination offset (per_page=100) en suivant `x-next-page`. */
  async paginate<T>(path: string, query: Query = {}, maxPages = 50): Promise<T[]> {
    const all: T[] = [];
    let page: number | undefined = 1;
    for (let i = 0; page !== undefined && i < maxPages; i++) {
      const res = await this.raw("GET", path, { query: { per_page: 100, ...query, page } });
      const items = (await res.json()) as T[];
      all.push(...items);
      const next = res.headers.get("x-next-page");
      page = next ? Number(next) : undefined;
      if (page !== undefined && !Number.isFinite(page)) page = undefined;
    }
    return all;
  }

  /** Requête GraphQL ; lève GitLabGraphQLError si `errors` au niveau racine. */
  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await this.raw("POST", "/api/graphql", { body: { query, variables } }, `${this.baseUrl}/api/graphql`);
    const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (json.errors?.length) {
      const msgs = json.errors.map((e) => e.message);
      throw new GitLabGraphQLError(`GitLab GraphQL : ${msgs.join(" ; ")}`, msgs);
    }
    if (json.data === undefined || json.data === null) {
      throw new GitLabGraphQLError("GitLab GraphQL : réponse sans data", []);
    }
    return json.data;
  }
}

export function createGitLabRest(url: string, token: string | TokenProvider, deps?: HttpDeps): GitLabRest {
  return new GitLabRest(url, token, deps);
}

/** Encode un id de projet (numérique ou path) pour une URL REST. */
export function pid(projectId: number | string): string {
  return encodeURIComponent(String(projectId));
}
