/**
 * Choix de la forge (ADR, amendement 12) : CLI de connexion (glab ou gh), jeton, client du moteur, et réglages git
 * qui en dépendent. Seul point, avec `app.ts`, qui choisit entre GitLab et GitHub.
 */
import type { Config, ForgeConfig, ForgeKind } from "../config/schema.js";
import type { GitLabApi } from "../contracts.js";
import { createGitHubApi } from "../github/api.js";
import { ghHost, ghToken, ghVersion, GhAuthError } from "../github/gh-auth.js";
import { createGitLabApi } from "../gitlab/api.js";
import { glabToken, glabVersion, GlabAuthError } from "../gitlab/glab-auth.js";
import { defaultExec, hostOf, type ExecFn, type ForgeAuthError, type TokenProvider } from "./auth.js";
import type { HttpDeps } from "./http.js";

/** CLI qui porte la connexion à la forge : SprintSaver lui demande le jeton et ne le stocke jamais. */
export interface ForgeCli {
  readonly kind: ForgeKind;
  /** Nom de la forge dans les messages. */
  readonly forgeName: "GitLab" | "GitHub";
  /** Commande (glab, gh). */
  readonly name: "glab" | "gh";
  /** Commande d'installation suggérée. */
  readonly install: string;
  /** Hôte de connexion de la CLI pour l'adresse de l'instance. */
  host(url: string): string;
  /** Version installée, null si la CLI est absente. */
  version(exec?: ExecFn): Promise<string | null>;
  /** Jeton de la connexion pour `host`, lu à la demande puis gardé en mémoire. */
  token(host: string, exec?: ExecFn): TokenProvider;
  /** Arguments de la connexion interactive (`<cli> auth login …`). */
  loginArgs(host: string): string[];
  /** Erreur de connexion propre à la CLI. */
  authError(message: string): ForgeAuthError;
}

const GLAB: ForgeCli = {
  kind: "gitlab",
  forgeName: "GitLab",
  name: "glab",
  install: "brew install glab",
  host: hostOf,
  version: (exec = defaultExec) => glabVersion(exec),
  token: (host, exec = defaultExec) => glabToken(host, exec),
  loginArgs: (host) => ["auth", "login", "--hostname", host],
  authError: (message) => new GlabAuthError(message),
};

const GH: ForgeCli = {
  kind: "github",
  forgeName: "GitHub",
  name: "gh",
  install: "brew install gh",
  host: ghHost,
  version: (exec = defaultExec) => ghVersion(exec),
  token: (host, exec = defaultExec) => ghToken(host, exec),
  // `workflow` s'ajoute aux scopes par défaut de gh (dont `repo`) : il permet de pousser une modification de
  // `.github/workflows/`.
  loginArgs: (host) => ["auth", "login", "--hostname", host, "--scopes", "workflow"],
  authError: (message) => new GhAuthError(message),
};

export function forgeCli(kind: ForgeKind): ForgeCli {
  return kind === "github" ? GH : GLAB;
}

/** Jeton de la connexion de la CLI pour la forge configurée. */
export function forgeToken(forge: Pick<ForgeConfig, "kind" | "url">, exec?: ExecFn): TokenProvider {
  const cli = forgeCli(forge.kind);
  return cli.token(cli.host(forge.url), exec);
}

/** Client de la forge pour le moteur. */
export function createForgeApi(config: Config, token: string | TokenProvider, deps: HttpDeps = {}): GitLabApi {
  return config.forge.kind === "github" ? createGitHubApi(config, deps, token) : createGitLabApi(config, deps, token);
}

/** Utilisateur de l'authentification Basic des remotes HTTPS : n'importe quel nom non vide convient à GitLab (`oauth2`). */
export function gitBasicUser(kind: ForgeKind): string {
  return kind === "github" ? "x-access-token" : "oauth2";
}
