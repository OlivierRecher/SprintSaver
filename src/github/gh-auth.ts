/**
 * Connexion GitHub déléguée à la CLI gh (ADR, amendement 12), comme celle de GitLab l'est à glab (amendement 2) :
 * SprintSaver ne stocke aucun jeton. L'utilisateur se connecte avec `gh auth login` ; gh range le jeton où il le
 * souhaite (trousseau du système par défaut). SprintSaver le relit à la demande par `gh auth token --hostname <hôte>`
 * (sortie documentée : le jeton seul) et ne le garde qu'en mémoire. `GH_TOKEN` / `GITHUB_TOKEN`, s'ils sont définis,
 * sont rendus par gh comme pour ses propres commandes.
 */
import { cachedToken, defaultExec, ForgeAuthError, type ExecFn, type TokenProvider } from "../forge/auth.js";
import { githubEndpoints } from "./rest.js";

export class GhAuthError extends ForgeAuthError {
  constructor(message: string) {
    super(message);
    this.name = "GhAuthError";
  }
}

/** Hôte de connexion gh : celui de l'adresse web de l'instance (`github.com` pour github.com et son API). */
export function ghHost(url: string): string {
  return new URL(githubEndpoints(url).webUrl).host;
}

/** Jeton de la connexion gh pour `host`, lu une fois puis gardé en mémoire ; `refresh` relit gh. */
export function ghToken(host: string, exec: ExecFn = defaultExec): TokenProvider {
  return cachedToken(`connexion gh (${host})`, () => readGhToken(host, exec));
}

export async function ghVersion(exec: ExecFn = defaultExec): Promise<string | null> {
  const res = await exec("gh", ["--version"]);
  return res.code === 0 ? (res.stdout.trim().split("\n")[0] ?? "gh") : null;
}

/** Un jeton GitHub : une seule ligne, sans espace (ghp_…, gho_…, github_pat_…, ou jeton d'une instance). */
export function parseGhToken(output: string): string | null {
  const line = output.trim();
  return /^[A-Za-z0-9_.-]{8,}$/.test(line) ? line : null;
}

export async function readGhToken(host: string, exec: ExecFn = defaultExec): Promise<string> {
  const res = await exec("gh", ["auth", "token", "--hostname", host]);
  if (res.code === 127) {
    throw new GhAuthError("gh introuvable : installe la CLI GitHub (`brew install gh`), puis `gh auth login`.");
  }
  const token = res.code === 0 ? parseGhToken(res.stdout) : null;
  if (!token) {
    throw new GhAuthError(`gh n'est pas connecté à ${host} : lance \`gh auth login --hostname ${host}\`, puis relance.`);
  }
  return token;
}
