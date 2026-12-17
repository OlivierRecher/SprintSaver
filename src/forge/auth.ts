/**
 * Jeton de la forge, fourni à la demande par la CLI de la forge (glab pour GitLab, gh pour GitHub ; ADR, amendements
 * 2 et 12). SprintSaver ne stocke aucun jeton : il le relit auprès de la CLI et ne le garde qu'en mémoire.
 */
import { execFile } from "node:child_process";

/** La CLI de la forge (glab, gh) est absente ou pas connectée à l'hôte. */
export class ForgeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForgeAuthError";
  }
}

/** Fournit le jeton à la demande. `refresh` relit la source (jeton OAuth expiré, nouvelle connexion). */
export interface TokenProvider {
  /** Description de la source, sans le jeton (messages d'erreur, doctor). */
  readonly label: string;
  get(): Promise<string>;
  refresh(): Promise<string>;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type ExecFn = (cmd: string, args: string[]) => Promise<ExecResult>;

export const defaultExec: ExecFn = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      // Commande absente (ENOENT) : code 127, comme un shell.
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 127) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

/** Jeton fixe (tests, banc d'essai). */
export function staticToken(token: string, label = "jeton fourni"): TokenProvider {
  return { label, get: async () => token, refresh: async () => token };
}

/** Jeton lu une fois par `read` puis gardé en mémoire ; un échec n'est pas mis en cache ; `refresh` relit. */
export function cachedToken(label: string, read: () => Promise<string>): TokenProvider {
  let value: Promise<string> | undefined;
  const load = (): Promise<string> => {
    const p = read();
    value = p;
    p.catch(() => {
      if (value === p) value = undefined;
    });
    return p;
  };
  return { label, get: () => value ?? load(), refresh: load };
}

export function hostOf(url: string): string {
  return new URL(url).host;
}
