/**
 * Découverte de la forge pour `sprintsaver init` et `doctor` (ADR, amendement 12) : une seule interface, une
 * implémentation par forge, sur les fonctions de `gitlab/discovery.ts` et `github/discovery.ts`.
 */
import type { ForgeKind } from "../config/schema.js";
import type { TokenProvider } from "./auth.js";
import type { HttpDeps } from "./http.js";
import {
  analyseProject,
  createLabel,
  findUserByUsername,
  getCiConfig,
  getProject,
  getUserDetails,
  checkProjectAccess,
  listAllowedStatuses,
  listLabels,
  listMemberProjects,
  type CiConfig,
  type LabelInfo,
  type NativeStatus,
  type ProjectAccessCheck,
  type ProjectAnalysis,
  type ProjectInfo,
  type TokenIdentity,
  type UserDetails,
} from "../gitlab/discovery.js";
import { createGitLabRest, GitLabHttpError } from "../gitlab/rest.js";
import {
  analyseGitHubRepo,
  checkGitHubRepoAccess,
  createGitHubLabel,
  findGitHubUser,
  getGitHubCiConfig,
  getGitHubIdentity,
  getGitHubRepo,
  listGitHubLabels,
  listGitHubRepos,
} from "../github/discovery.js";
import { createGitHubRest } from "../github/rest.js";

export interface LabelToCreate {
  name: string;
  color: string;
  description?: string;
}

export interface ForgeDiscovery {
  readonly kind: ForgeKind;
  /** Identité du jeton : compte personnel, ou jeton sans utilisateur (jeton de projet GitLab, GitHub App). */
  identity(): Promise<TokenIdentity>;
  /** Utilisateur par son username, null s'il n'existe pas. GitLab peut lever `UserLookupUnavailableError`. */
  findUser(username: string): Promise<UserDetails | null>;
  /** Projets accessibles au compte. */
  listProjects(): Promise<ProjectInfo[]>;
  /** Un projet par id ou par chemin (`groupe/projet`, `owner/repo`). */
  getProject(idOrPath: number | string): Promise<ProjectInfo>;
  listLabels(project: ProjectInfo): Promise<LabelInfo[]>;
  /** Crée un label ; false s'il existait déjà. */
  createLabel(project: ProjectInfo, label: LabelToCreate): Promise<boolean>;
  /** Statuts natifs des tickets (champ Status de GitLab) ; GitHub n'en a pas : []. */
  listStatuses(project: ProjectInfo): Promise<NativeStatus[]>;
  /** Config CI de la branche par défaut (`.gitlab-ci.yml`, ou workflows GitHub Actions concaténés). */
  ciConfig(project: ProjectInfo): Promise<CiConfig>;
  /** Détection simple (repli de l'agent de configuration). */
  analyse(project: ProjectInfo): Promise<ProjectAnalysis>;
  /** Accès au projet avec ce jeton, et ses scopes s'ils sont lisibles. Ne lève que sur une erreur réseau. */
  checkAccess(projectId: number): Promise<ProjectAccessCheck>;
}

export function createForgeDiscovery(kind: ForgeKind, url: string, token: string | TokenProvider, deps: HttpDeps = {}): ForgeDiscovery {
  return kind === "github" ? githubDiscovery(url, token, deps) : gitlabDiscovery(url, token, deps);
}

function gitlabDiscovery(url: string, token: string | TokenProvider, deps: HttpDeps): ForgeDiscovery {
  const rest = createGitLabRest(url, token, deps);
  return {
    kind: "gitlab",
    identity: () => getUserDetails(rest),
    findUser: (username) => findUserByUsername(rest, username),
    listProjects: () => listMemberProjects(rest),
    getProject: (idOrPath) => getProject(rest, idOrPath),
    listLabels: (p) => listLabels(rest, p.id),
    createLabel: async (p, l) => {
      try {
        await createLabel(rest, p.id, l.name, l.color, l.description);
        return true;
      } catch (err) {
        if (err instanceof GitLabHttpError && err.status === 409) return false;
        throw err;
      }
    },
    listStatuses: (p) => listAllowedStatuses(rest, p.pathWithNamespace),
    ciConfig: (p) => getCiConfig(rest, p.id, p.defaultBranch),
    analyse: (p) => analyseProject(rest, p.id, p.defaultBranch),
    checkAccess: (projectId) => checkProjectAccess(rest, projectId),
  };
}

function githubDiscovery(url: string, token: string | TokenProvider, deps: HttpDeps): ForgeDiscovery {
  const rest = createGitHubRest(url, token, deps);
  return {
    kind: "github",
    identity: () => getGitHubIdentity(rest),
    findUser: (username) => findGitHubUser(rest, username),
    listProjects: () => listGitHubRepos(rest),
    getProject: (idOrPath) => getGitHubRepo(rest, idOrPath),
    listLabels: (p) => listGitHubLabels(rest, p.pathWithNamespace),
    createLabel: (p, l) => createGitHubLabel(rest, p.pathWithNamespace, l.name, l.color, l.description),
    listStatuses: async () => [],
    ciConfig: (p) => getGitHubCiConfig(rest, p.pathWithNamespace, p.defaultBranch),
    analyse: (p) => analyseGitHubRepo(rest, p.pathWithNamespace, p.defaultBranch),
    checkAccess: (projectId) => checkGitHubRepoAccess(rest, projectId),
  };
}
