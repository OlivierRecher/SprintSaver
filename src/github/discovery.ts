/**
 * Découverte GitHub pour `sprintsaver init` et `doctor` (ADR, amendement 12) : identité, dépôts, labels, workflows
 * GitHub Actions, fichiers racine, accès et scopes du jeton. Même formes que la découverte GitLab
 * (gitlab/discovery.ts), dont les fonctions de détection pures sont réutilisées.
 */
import { log } from "../log.js";
import {
  detectStacks,
  InvalidTokenError,
  type CiConfig,
  type LabelInfo,
  type ProjectAccessCheck,
  type ProjectAnalysis,
  type ProjectInfo,
  type TokenIdentity,
  type UserDetails,
} from "../gitlab/discovery.js";
import { GitHubHttpError, githubEndpoints, type GitHubRest } from "./rest.js";

/** Scope classique nécessaire : issues, PR, statuts, Actions (lecture et relance). */
export const GITHUB_REQUIRED_SCOPE = "repo";
/** Scope nécessaire pour pousser une modification de `.github/workflows/`. */
export const GITHUB_WORKFLOW_SCOPE = "workflow";

const invalidToken = () =>
  new InvalidTokenError(
    "Jeton GitHub refusé (HTTP 401) : il est invalide, expiré ou révoqué. Reconnecte gh (`gh auth login`), puis relance `sprintsaver init`.",
  );

interface RawRepo {
  id: number;
  name: string;
  full_name: string;
  clone_url: string;
  html_url: string;
  default_branch?: string | null;
  archived?: boolean;
  permissions?: { push?: boolean; admin?: boolean; maintain?: boolean };
}

interface RawContent {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "submodule";
}

function toInfo(r: RawRepo): ProjectInfo {
  return {
    forge: "github",
    id: r.id,
    name: r.name,
    pathWithNamespace: r.full_name,
    httpUrl: r.clone_url,
    webUrl: r.html_url,
    defaultBranch: r.default_branch || "main",
  };
}

function rethrow401(err: unknown): never {
  if (err instanceof GitHubHttpError && err.status === 401) throw invalidToken();
  throw err;
}

/**
 * Identité du jeton gh. Un jeton d'installation de GitHub App n'a pas d'utilisateur (`GET /user` → 403) : comme un
 * jeton de projet GitLab, l'humain à qui assigner les PR est alors demandé.
 */
export async function getGitHubIdentity(rest: GitHubRest): Promise<TokenIdentity> {
  let u: { id: number; login: string; name?: string | null; email?: string | null; type?: string };
  try {
    u = await rest.get("/user");
  } catch (err) {
    if (err instanceof GitHubHttpError && (err.status === 403 || err.status === 404)) return { kind: "project" };
    rethrow401(err);
  }
  if (u.type === "Bot") return { kind: "project" };
  return { kind: "personal", user: { id: u.id, username: u.login, name: u.name || u.login, email: u.email || undefined } };
}

/** Utilisateur GitHub par son login, ou null s'il n'existe pas. */
export async function findGitHubUser(rest: GitHubRest, username: string): Promise<UserDetails | null> {
  const wanted = username.trim().replace(/^@/, "");
  if (!wanted) return null;
  try {
    const u = await rest.get<{ id: number; login: string; name?: string | null; email?: string | null }>(
      `/users/${encodeURIComponent(wanted)}`,
    );
    return { id: u.id, username: u.login, name: u.name || u.login, email: u.email || undefined };
  } catch (err) {
    if (err instanceof GitHubHttpError && err.status === 404) return null;
    rethrow401(err);
  }
}

/** Dépôts accessibles au compte (propriétaire, collaborateur, membre d'une organisation), non archivés. */
export async function listGitHubRepos(rest: GitHubRest): Promise<ProjectInfo[]> {
  const repos = await rest
    .paginate<RawRepo>("/user/repos", { affiliation: "owner,collaborator,organization_member", sort: "full_name", direction: "asc" }, 10)
    .catch(rethrow401);
  return repos.filter((r) => !r.archived).map(toInfo);
}

/** Un dépôt par id ou par chemin (`owner/repo`). */
export async function getGitHubRepo(rest: GitHubRest, idOrPath: number | string): Promise<ProjectInfo> {
  const path =
    typeof idOrPath === "number" ? `/repositories/${idOrPath}` : `/repos/${idOrPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "")}`;
  return toInfo(await rest.get<RawRepo>(path).catch(rethrow401));
}

export async function listGitHubLabels(rest: GitHubRest, repo: string): Promise<LabelInfo[]> {
  const raw = await rest.paginate<{ name: string; color: string }>(`/repos/${repo}/labels`, {}, 10);
  return raw.map((l) => ({ name: l.name, color: `#${l.color}` }));
}

/** Crée un label ; false s'il existait déjà (422 `already_exists`). Couleur sans `#`, description ≤ 100 caractères. */
export async function createGitHubLabel(
  rest: GitHubRest,
  repo: string,
  name: string,
  color: string,
  description?: string,
): Promise<boolean> {
  try {
    await rest.post(`/repos/${repo}/labels`, {
      name,
      color: color.replace(/^#/, ""),
      ...(description ? { description: description.slice(0, 100) } : {}),
    });
    return true;
  } catch (err) {
    if (err instanceof GitHubHttpError && err.status === 422 && /already_exists/.test(err.message)) return false;
    throw err;
  }
}

/** Entrées d'un dossier du dépôt ([] s'il n'existe pas). */
async function listDir(rest: GitHubRest, repo: string, dir: string, ref: string): Promise<RawContent[]> {
  try {
    const res = await rest.get<RawContent[] | RawContent>(`/repos/${repo}/contents${dir ? `/${dir}` : ""}`, { ref });
    return Array.isArray(res) ? res : [];
  } catch (err) {
    if (err instanceof GitHubHttpError && err.status === 404) return [];
    throw err;
  }
}

/** Contenu brut d'un fichier, ou null s'il n'existe pas. */
export async function readGitHubFile(rest: GitHubRest, repo: string, path: string, ref: string): Promise<string | null> {
  try {
    return await rest.text(
      `/repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`,
      { ref },
      {
        Accept: "application/vnd.github.raw+json",
      },
    );
  } catch (err) {
    if (err instanceof GitHubHttpError && err.status === 404) return null;
    throw err;
  }
}

/** Workflows GitHub Actions de la branche `ref`, concaténés avec leur chemin en en-tête (`raw`), ou `none`. */
export async function getGitHubCiConfig(rest: GitHubRest, repo: string, ref: string): Promise<CiConfig> {
  const files = (await listDir(rest, repo, ".github/workflows", ref)).filter((f) => f.type === "file" && /\.ya?ml$/i.test(f.name));
  const parts: string[] = [];
  for (const f of files.sort((a, b) => a.path.localeCompare(b.path))) {
    const content = await readGitHubFile(rest, repo, f.path, ref);
    if (content !== null) parts.push(`# ===== ${f.path} =====\n${content.trimEnd()}`);
  }
  return parts.length ? { source: "raw", yaml: parts.join("\n\n") } : { source: "none", yaml: "" };
}

/** Détection simple (repli de l'agent) : fichiers racine, package.json, workflows. */
export async function analyseGitHubRepo(rest: GitHubRest, repo: string, ref: string): Promise<ProjectAnalysis> {
  const rootFiles = (await listDir(rest, repo, "", ref)).map((e) => e.name);
  const contents: Record<string, string | undefined> = {};
  if (rootFiles.includes("package.json")) {
    try {
      contents["package.json"] = (await readGitHubFile(rest, repo, "package.json", ref)) ?? undefined;
    } catch (err) {
      log.warn({ repo, err: err instanceof Error ? err.message : String(err) }, "Lecture de package.json impossible");
    }
  }
  const workflows = rootFiles.includes(".github")
    ? (await listDir(rest, repo, ".github/workflows", ref)).filter((f) => /\.ya?ml$/i.test(f.name))
    : [];
  return {
    rootFiles,
    stacks: detectStacks(rootFiles, contents),
    // Sur GitHub, tous les workflows du commit sont suivis : la source n'est pas utilisée.
    ciSource: "merge_request",
    hasCi: workflows.length > 0,
    hasWorktreeInclude: rootFiles.includes(".worktreeinclude"),
  };
}

/**
 * Accès au dépôt avec le jeton gh : lisible, droit de pousser, scopes classiques (`X-OAuth-Scopes`, absent pour un
 * jeton à grain fin ou d'installation). Ne lève que sur une erreur réseau.
 */
export async function checkGitHubRepoAccess(rest: GitHubRest, projectId: number): Promise<ProjectAccessCheck> {
  try {
    const res = await rest.raw("GET", `/repositories/${projectId}`);
    const header = res.headers.get("x-oauth-scopes");
    const repo = (await res.json()) as RawRepo;
    const scopes =
      header === null
        ? undefined
        : header
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    const canPush = repo.permissions ? Boolean(repo.permissions.push || repo.permissions.admin || repo.permissions.maintain) : undefined;
    return { accessible: true, ...(scopes ? { scopes } : {}), ...(canPush !== undefined ? { canPush } : {}) };
  } catch (err) {
    if (!(err instanceof GitHubHttpError) || err.status === 0) throw err;
    return { accessible: false, status: err.status };
  }
}

export interface GitHubBase {
  /** Adresse web de l'instance (https://github.com, https://<sous-domaine>.ghe.com, ou l'instance GHES). */
  base: string;
  /** `owner/repo` si l'URL saisie pointait vers un dépôt (ou une de ses pages). */
  projectPath?: string;
}

/**
 * Adresse de l'instance GitHub à partir de ce que l'utilisateur a collé : adresse de l'instance, URL d'un dépôt
 * (https://github.com/owner/repo) ou d'une de ses pages (…/issues/12). GitHub n'a pas de sous-chemin d'instance :
 * les deux premiers segments du chemin désignent le dépôt.
 */
export function resolveGitHubBase(url: string): GitHubBase {
  const u = new URL(url.trim());
  const base = githubEndpoints(u.href).webUrl;
  // Une URL d'API (api.github.com/repos/…) ne désigne pas un dépôt par ses deux premiers segments.
  const projectPath = /^api\./i.test(u.host) || u.pathname.startsWith("/api/") ? undefined : githubRepoFromPath(u.pathname);
  return projectPath ? { base, projectPath } : { base };
}

/** `owner/repo` d'un chemin d'URL GitHub (`/owner/repo.git`, `/owner/repo/pull/3`), ou undefined. */
export function githubRepoFromPath(pathname: string): string | undefined {
  const segments = decodeURIComponent(pathname)
    .split("/")
    .filter(Boolean)
    .map((s) => s.replace(/\.git$/, ""));
  return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : undefined;
}
