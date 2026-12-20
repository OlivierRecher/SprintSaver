/**
 * Avant / après dans la MR (ADR, amendement 3) : changements de données et d'API décrits par la rédaction, et
 * captures avant/après si le changement touche l'interface. Les captures ne bloquent jamais la livraison : un
 * échec est signalé dans la MR.
 */
import { existsSync, realpathSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { AgentRunError, type AnalysisResult } from "../../contracts.js";
import type { ScreenCapture } from "../../domain/mr-description.js";
import { UiCapturesOutput, type MrWriteupOutput } from "../../phases/schemas.js";
import { buildUiCapturesPrompt, type TicketContext } from "../../phases/prompts.js";
import { log } from "../../log.js";
import { AGENT_ERROR_LABELS } from "../errors.js";
import type { Showcase } from "../mr.js";
import type { TicketRun } from "../run.js";
import { errorMessage, shortFact } from "../util.js";
import { proposeLaunchRecipe } from "./retro.js";

/** Écrans capturés au plus par MR (chaque écran = une paire avant/après). */
export const MAX_UI_SCREENS = 4;
const CAPTURES_SUBDIR = join(".sprintsaver", "captures");
const CAPTURE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

/** Worktree « avant » des captures, à côté de celui du ticket (le point est exclu des noms de projet). */
export function baseWorktreePath(worktreePath: string): string {
  return `${worktreePath}.avant`;
}

export async function showcase(
  run: TicketRun,
  writeup: MrWriteupOutput,
  ticket: TicketContext,
  analysis: AnalysisResult,
  diff: string,
): Promise<Showcase> {
  const dataChanges = writeup.dataChanges.filter((d) => d.subject.trim() !== "" && (d.before.trim() !== "" || d.after.trim() !== ""));
  const enabled = run.deps.config.screenshots.enabled && run.effort.steps.screenshots;
  if (!writeup.changeKinds.includes("ui") || !enabled) return { captures: [], dataChanges };
  const screens = writeup.uiScreens.filter((s) => s.label.trim() !== "").slice(0, MAX_UI_SCREENS);
  if (screens.length === 0) {
    return { captures: [], capturesMissing: "aucun écran à capturer n'a été désigné", dataChanges };
  }
  return { ...(await captureScreens(run, screens, ticket, analysis, diff)), dataChanges };
}

async function captureScreens(
  run: TicketRun,
  screens: { label: string; howToReach: string }[],
  ticket: TicketContext,
  analysis: AnalysisResult,
  diff: string,
): Promise<Omit<Showcase, "dataChanges">> {
  const { git } = run.deps;
  const basePath = baseWorktreePath(run.wt);
  const capturesDir = join(run.wt, CAPTURES_SUBDIR);
  // Raison affichée dans la MR : courte et sans détail local (chemins, sorties de commande), qui reste au journal.
  let stage = "échec de la préparation de la version « avant »";
  try {
    await rm(capturesDir, { recursive: true, force: true });
    await mkdir(capturesDir, { recursive: true });
    await git.createBaseWorktree(run.project, run.wt, basePath);
    await git.prepareWorktree(run.project, basePath, run.limits.commandTimeoutMin * 60_000);
    stage = "échec de la session de captures";
    const res = await run.runAgent(
      "ui-captures",
      UiCapturesOutput,
      buildUiCapturesPrompt({ ticket, analysis, screens, basePath, capturesDir: CAPTURES_SUBDIR, diff }),
      (o) => [
        shortFact(`captures : ${o.captures.length}/${screens.length}`),
        ...(o.skippedReason ? [shortFact(`manquantes : ${o.skippedReason}`)] : []),
      ],
      { extraWritableRoots: [basePath] },
    );
    await proposeLaunchRecipe(run, res.output.launchRecipe);
    return await publishCaptures(run, res.output, capturesDir);
  } catch (err) {
    if ((err instanceof AgentRunError && err.reason === "aborted") || run.stopSignal?.aborted) throw err;
    log.warn({ ticket: run.key, err: errorMessage(err) }, "Captures d'écran impossibles, MR livrée sans captures");
    const why = err instanceof AgentRunError ? ` (${AGENT_ERROR_LABELS[err.reason]})` : "";
    return { captures: [], capturesMissing: `${stage}${why}` };
  } finally {
    await cleanupAfterCaptures(run, basePath);
  }
}

/** Téléverse les captures valides (dossier de captures, format image) et prépare leur rendu. */
async function publishCaptures(run: TicketRun, output: UiCapturesOutput, capturesDir: string): Promise<Omit<Showcase, "dataChanges">> {
  const problems: string[] = [];
  const upload = async (label: string, side: "avant" | "après", raw: string): Promise<string | undefined> => {
    if (raw.trim() === "") return undefined;
    // Liens résolus : une capture ne peut pas désigner un fichier hors du dossier de captures.
    const abs = resolve(run.wt, raw.trim());
    const real = existsSync(abs) ? realpathSync(abs) : null;
    if (real === null || !real.startsWith(realpathSync(capturesDir) + sep) || !CAPTURE_EXTENSIONS.has(extname(real).toLowerCase())) {
      problems.push(`${label} (${side}) : fichier invalide ou absent`);
      return undefined;
    }
    try {
      return (await run.deps.gitlab.uploadFile(run.project.id, real)).markdown;
    } catch (err) {
      problems.push(`${label} (${side}) : téléversement impossible`);
      log.warn({ ticket: run.key, file: abs, err: errorMessage(err) }, "Capture non téléversée");
      return undefined;
    }
  };

  const captures: ScreenCapture[] = [];
  for (const c of output.captures.slice(0, MAX_UI_SCREENS)) {
    const beforeMarkdown = await upload(c.label, "avant", c.before);
    const afterMarkdown = await upload(c.label, "après", c.after);
    if (afterMarkdown === undefined && beforeMarkdown === undefined) continue;
    captures.push({ label: c.label, beforeMarkdown, afterMarkdown, note: c.note });
  }
  const missing = [output.skippedReason.trim(), ...problems].filter((m) => m !== "").join(" ; ");
  if (captures.length === 0 && missing === "") return { captures, capturesMissing: "la session n'a produit aucune capture" };
  return missing === "" ? { captures } : { captures, capturesMissing: missing };
}

/** Supprime le worktree « avant » et annule toute modification laissée dans le worktree par la session. */
async function cleanupAfterCaptures(run: TicketRun, basePath: string): Promise<void> {
  const { git } = run.deps;
  try {
    if (existsSync(basePath)) await git.removeWorktree(run.project, basePath);
  } catch (err) {
    log.warn({ ticket: run.key, basePath, err: errorMessage(err) }, "Worktree « avant » non supprimé");
  }
  try {
    if (await git.isDirty(run.wt)) {
      log.warn({ ticket: run.key }, "La session de captures a modifié le worktree : modifications annulées");
      await git.discardChanges(run.wt);
    }
  } catch (err) {
    log.warn({ ticket: run.key, err: errorMessage(err) }, "Nettoyage du worktree après les captures impossible");
  }
}

/** Supprime le worktree du ticket et, s'il reste (crash pendant les captures), son worktree « avant ». */
export async function removeTicketWorktrees(run: TicketRun): Promise<void> {
  const { git } = run.deps;
  if (existsSync(baseWorktreePath(run.wt))) await git.removeWorktree(run.project, baseWorktreePath(run.wt));
  await git.removeWorktree(run.project, run.wt);
}
