/** Étape « prepared » : clone de référence, worktree du ticket préparé, images du ticket téléchargées. */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { log } from "../../log.js";
import type { TicketRun } from "../run.js";

/** Dossier local à l'outil dans le worktree (ignoré par git) : images du ticket. */
export const IMAGES_SUBDIR = join(".sprintsaver", "images");
const COMMIT_LIST_MAX = 50;

export async function prepare(run: TicketRun): Promise<void> {
  const { git, gitlab } = run.deps;
  const { project, state } = run;
  await git.ensureReferenceClone(project);
  // Nouveau passage (ticket neuf ou bloqué remis en file) : on ne réutilise pas un worktree existant,
  // on le recrée depuis le remote. Une reprise après crash (recreateWorktree absent) le garde.
  if (state.recreateWorktree && existsSync(run.wt)) {
    log.info({ ticket: run.key, worktree: run.wt }, "Worktree existant supprimé : il est recréé depuis le remote");
    await git.removeWorktree(project, run.wt);
  }
  const existedOnRemote = await git.remoteBranchExists(project, state.branch);
  const { reused } = await git.createOrReuseWorktree(project, state.branch, run.wt);
  if (!reused && !existedOnRemote && !state.baseShaAtStart) {
    state.baseShaAtStart = await git.headSha(run.wt);
  }
  await git.prepareWorktree(project, run.wt, run.limits.commandTimeoutMin * 60_000);
  state.priorCommits = await branchCommits(run);
  state.recreateWorktree = false;

  const imagesDir = await createToolDir(run.wt);
  const ticket = await run.ticketContext();
  const texts = [ticket.issue.description, ...ticket.notes.map((n) => n.body)];
  let files: string[];
  if (gitlab.downloadImagesDetailed) {
    const res = await gitlab.downloadImagesDetailed(project, texts, imagesDir);
    files = res.saved;
    state.imagesFailed = res.failed.map((f) => `${f.url}${f.status !== undefined ? ` (HTTP ${f.status})` : ""}`);
    if (res.failed.length > 0) {
      log.warn({ ticket: run.key, failed: state.imagesFailed }, `${res.failed.length} image(s) du ticket non téléchargée(s)`);
    }
  } else {
    files = await gitlab.downloadImages(project, texts, imagesDir);
  }
  ticket.imagePaths = files.map((f) => (isAbsolute(f) ? relative(run.wt, f) : f));
  ticket.imagesFailed = state.imagesFailed;
}

/** Worktree du ticket, recréé depuis le remote s'il a été supprimé (livraison, nettoyage manuel). */
export async function ensureWorktree(run: TicketRun): Promise<void> {
  if (existsSync(run.wt)) return;
  const { git } = run.deps;
  await git.ensureReferenceClone(run.project);
  await git.createOrReuseWorktree(run.project, run.state.branch, run.wt);
  await git.prepareWorktree(run.project, run.wt, run.limits.commandTimeoutMin * 60_000);
  await createToolDir(run.wt);
}

/**
 * Dossier local à l'outil, ignoré par git (le .gitignore « * » s'ignore lui-même) : sans lui, les fichiers
 * temporaires des sessions seraient commités. Renvoie le dossier des images.
 */
async function createToolDir(worktree: string): Promise<string> {
  const imagesDir = join(worktree, IMAGES_SUBDIR);
  await mkdir(imagesDir, { recursive: true });
  await writeFile(join(worktree, ".sprintsaver", ".gitignore"), "*\n", "utf8");
  return imagesDir;
}

/** Commits du ticket présents sur la branche (`origin/<défaut>..HEAD`), le plus récent d'abord. */
async function branchCommits(run: TicketRun): Promise<string[]> {
  const range = `origin/${run.project.defaultBranch}..HEAD`;
  try {
    const res = await run.deps.git.run(run.wt, `git log --oneline --no-decorate -n ${COMMIT_LIST_MAX} ${shellQuote(range)}`, 60_000);
    if (res.exitCode !== 0 || res.timedOut) return [];
    return res.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[0-9a-f]{7,40}\s/.test(l));
  } catch (err) {
    log.debug({ err, ticket: run.key }, "Liste des commits de la branche impossible");
    return [];
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
