/**
 * Client HTTP commun aux forges (GitLab, GitHub), basé sur `fetch`.
 * - Auth : jeton fourni par la CLI de la forge (relu une fois sur un 401). Le jeton n'apparaît jamais dans les
 *   messages d'erreur ni les logs.
 * - Retry simple sur 429 / 5xx / erreur réseau / limite de débit signalée par la forge (2 nouvelles tentatives,
 *   backoff linéaire ou `retry-after`). Les requêtes non idempotentes (POST/PUT/PATCH/DELETE) ne sont rejouées que
 *   sur une limite de débit ou sur une erreur réseau garantissant que la requête n'est jamais partie
 *   (ECONNREFUSED, ENOTFOUND, EAI_AGAIN), pour ne pas doubler un commentaire ou une MR. Toute autre erreur réseau
 *   (reset, timeout…) est propagée.
 * - `fetch`, `sleep` et l'horloge injectables pour les tests.
 */
import { staticToken, type TokenProvider } from "./auth.js";
import { log } from "../log.js";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number) => Promise<void>;

export interface HttpDeps {
  fetch?: FetchFn;
  sleep?: SleepFn;
  /** Horloge (ms), injectable pour les tests d'attente de pipeline. */
  now?: () => number;
  /** Délai de base entre deux tentatives (ms). Défaut 1000. */
  retryDelayMs?: number;
}

export type QueryValue = string | number | boolean | undefined | null | (string | number)[];
export type Query = Record<string, QueryValue>;

/** Réponse HTTP non 2xx (ou erreur réseau : `status` 0) d'une forge. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly method: string,
    readonly path: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const MAX_RETRIES = 2;

/** Erreurs réseau survenant avant l'envoi de la requête (connexion refusée, DNS) : rejouer est sans risque. */
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** Code système d'une erreur réseau (`fetch` de Node l'expose dans `cause`, parfois imbriqué). */
export function networkErrorCode(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && typeof cur === "object" && cur !== null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string") return code;
    const errors = (cur as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0) {
      const sub = networkErrorCode(errors[0]);
      if (sub) return sub;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Paramètres de requête ; un tableau donne `clé[]=a&clé[]=b` (convention GitLab). */
export function buildQuery(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      const k = key.endsWith("[]") ? key : `${key}[]`;
      for (const v of value) params.append(k, String(v));
    } else {
      params.append(key, String(value));
    }
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Corps multipart (téléversement). Exclusif de `body` ; le Content-Type (boundary) est posé par fetch. */
  form?: FormData;
  /** En-têtes en plus (ou à la place) de ceux du client, ex. `Accept` d'un diff. */
  headers?: Record<string, string>;
}

/** Client d'une forge : sous-classé par GitLabRest et GitHubRest (en-têtes d'auth, erreurs, pagination, GraphQL). */
export abstract class HttpClient {
  readonly fetchFn: FetchFn;
  readonly sleep: SleepFn;
  readonly now: () => number;
  protected readonly retryDelayMs: number;
  /** Source du jeton. */
  protected readonly auth: TokenProvider;
  /** Le jeton est une chaîne fixe (tests) plutôt qu'un fournisseur (CLI de la forge). */
  protected readonly fixedToken: boolean;

  constructor(
    /** Nom affiché dans les messages : « GitLab », « GitHub ». */
    readonly forgeName: string,
    readonly apiUrl: string,
    token: string | TokenProvider,
    deps: HttpDeps = {},
  ) {
    this.auth = typeof token === "string" ? staticToken(token) : token;
    this.fixedToken = typeof token === "string";
    this.fetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? (() => Date.now());
    this.retryDelayMs = deps.retryDelayMs ?? 1000;
  }

  /** En-têtes d'authentification et d'acceptation de la forge. */
  protected abstract headers(token: string): Record<string, string>;

  /** Erreur propre à la forge (les appelants testent `instanceof`). */
  protected abstract makeError(message: string, method: string, path: string, status: number): HttpError;

  /** Délai d'attente (ms) quand la réponse signale une limite de débit propre à la forge, sinon null. */
  protected rateLimitDelay(_res: Response): number | null {
    return null;
  }

  /** Requête brute avec retry ; lève l'erreur de la forge si statut non 2xx. */
  async raw(method: string, path: string, opts: RequestOptions = {}, absoluteUrl?: string): Promise<Response> {
    const url = absoluteUrl ?? `${this.apiUrl}${path}${buildQuery(opts.query)}`;
    const displayPath = absoluteUrl ? new URL(absoluteUrl).pathname : path;
    let token = await this.auth.get();
    let refreshed = false;
    let body: string | FormData | undefined;
    if (opts.form !== undefined) body = opts.form;
    else if (opts.body !== undefined) body = JSON.stringify(opts.body);
    const idempotent = method === "GET" || method === "HEAD";

    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { ...this.headers(token), ...opts.headers };
      if (typeof body === "string") headers["Content-Type"] = "application/json";
      let res: Response;
      try {
        res = await this.fetchFn(url, { method, headers, body });
      } catch (err) {
        const code = networkErrorCode(err);
        const safeToReplay = idempotent || (code !== undefined && NOT_SENT_CODES.has(code));
        if (safeToReplay && attempt < MAX_RETRIES) {
          log.warn({ method, path: displayPath, attempt }, `${this.forgeName} : erreur réseau, nouvelle tentative`);
          await this.sleep(this.retryDelayMs * (attempt + 1));
          continue;
        }
        const reason = `${err instanceof Error ? err.message : String(err)}${code ? ` [${code}]` : ""}`;
        throw this.makeError(`${this.forgeName} ${method} ${displayPath} : erreur réseau (${reason})`, method, displayPath, 0);
      }
      if (res.ok) return res;

      // Jeton expiré (OAuth) ou reconnexion de la CLI entre-temps : on relit la source une fois.
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        const fresh = await this.auth.refresh().catch(() => token);
        if (fresh !== token) {
          token = fresh;
          await res.body?.cancel().catch(() => undefined);
          attempt--; // ne compte pas comme une tentative de retry réseau
          continue;
        }
      }

      const limited = this.rateLimitDelay(res);
      const retryable = res.status === 429 || limited !== null || (idempotent && res.status >= 500);
      if (retryable && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const delay = limited ?? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.retryDelayMs * (attempt + 1));
        log.warn({ method, path: displayPath, status: res.status, attempt }, `${this.forgeName} : réponse transitoire, nouvelle tentative`);
        await res.body?.cancel().catch(() => undefined);
        await this.sleep(delay);
        continue;
      }
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300).replaceAll(token, "***");
      } catch {
        // ignore
      }
      throw this.makeError(
        `${this.forgeName} ${method} ${displayPath} → HTTP ${res.status}${detail ? ` : ${detail}` : ""}`,
        method,
        displayPath,
        res.status,
      );
    }
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.raw(method, path, opts);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw this.makeError(`${this.forgeName} ${method} ${path} : réponse JSON invalide`, method, path, res.status);
    }
  }

  get<T>(path: string, query?: Query): Promise<T> {
    return this.request<T>("GET", path, { query });
  }
  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("POST", path, { body });
  }
  put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("PUT", path, { body });
  }
  patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("PATCH", path, { body });
  }

  async text(path: string, query?: Query, headers?: Record<string, string>): Promise<string> {
    const res = await this.raw("GET", path, { query, ...(headers ? { headers } : {}) });
    return res.text();
  }

  async bytes(path: string): Promise<Uint8Array> {
    const res = await this.raw("GET", path);
    return new Uint8Array(await res.arrayBuffer());
  }
}
