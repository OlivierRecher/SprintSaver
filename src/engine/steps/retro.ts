/**
 * Amélioration continue des skills (ADR § 10, amendement 7) : rétro de fin de ticket et recette de lancement
 * de l'application, proposées en patch sur `skills/projects/<projet>.md`. Ni l'une ni l'autre ne bloque.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { paths, toolRoot } from "../../config/paths.js";
import { CAPTURES_HEADING, launchRecipePatch } from "../../domain/project-skill.js";
import { RetroOutput } from "../../phases/schemas.js";
import { buildRetroPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import type { TicketRun } from "../run.js";
import { errorMessage } from "../util.js";

export async function retro(run: TicketRun): Promise<void> {
  const { config, recorder } = run.deps;
  const st = run.state;
  if (!config.retro.enabled || (st.phase !== "finalized" && st.phase !== "blocked")) return;
  try {
    const root = skillsRepoRoot(run);
    const projectSkill = await readProjectSkill(run);
    const summaries = await recorder.readSummaries(run.key);
    const res = await run.runAgent(
      "retro",
      RetroOutput,
      buildRetroPrompt({
        projectName: run.project.name,
        outcome: st.phase === "finalized" ? "finalized" : "blocked",
        blockedReason: st.blockedReason,
        summaries,
        projectSkill,
      }),
      (o) => [`${o.lessons.length} leçon(s)`, o.patch.trim() ? "patch proposé" : "aucun patch"],
      { worktreePath: root },
    );
    const dir = paths.run(run.key);
    await mkdir(dir, { recursive: true });
    const lessons =
      res.output.lessons.length > 0
        ? res.output.lessons.map((l) => `- ${l}`)
        : ["Aucune leçon : le ticket n'a pas coûté d'itération évitable."];
    await writeFile(join(dir, "retro.md"), [`# Rétro ${run.key}`, "", ...lessons, ""].join("\n"), "utf8");
    const patch = res.output.patch.trim();
    if (patch) {
      const patchPath = join(dir, "retro.patch");
      await writeFile(patchPath, `${patch}\n`, "utf8");
      log.info({ ticket: run.key, patch: patchPath }, `Rétro : patch de skills proposé dans ${patchPath} (git apply dans ${root})`);
    } else {
      log.info({ ticket: run.key, retro: join(dir, "retro.md") }, `Rétro écrite dans ${join(dir, "retro.md")} (aucun patch proposé)`);
    }
  } catch (err) {
    log.error({ err, ticket: run.key }, `Rétro de ${run.key} en échec : ${errorMessage(err)}`);
  }
}

/**
 * Recette de lancement trouvée par la session de captures : proposée en patch sur la section « Captures
 * d'écran » du skill projet, pour que les reviews et captures suivantes repartent de là. Sans effet sur la
 * livraison si l'écriture échoue.
 */
export async function proposeLaunchRecipe(run: TicketRun, recipe: string): Promise<void> {
  if (recipe.trim() === "") return;
  try {
    const patch = launchRecipePatch({
      projectName: run.project.name,
      current: await readProjectSkill(run),
      template: (await readProjectSkill(run, "_template.md")) ?? `# Projet <nom>\n\n${CAPTURES_HEADING}\n`,
      recipe,
    });
    if (!patch) return;
    const dir = paths.run(run.key);
    await mkdir(dir, { recursive: true });
    const patchPath = join(dir, "launch-recipe.patch");
    await writeFile(patchPath, patch, "utf8");
    log.info(
      { ticket: run.key, patch: patchPath },
      `Recette de lancement proposée dans ${patchPath} (git apply dans ${skillsRepoRoot(run)})`,
    );
  } catch (err) {
    log.warn({ ticket: run.key, err: errorMessage(err) }, "Recette de lancement non écrite");
  }
}

function skillsRepoRoot(run: TicketRun): string {
  return run.deps.skillsRepoRoot ?? toolRoot();
}

/** `skills/projects/<projet>.md` du dépôt SprintSaver, ou null s'il n'existe pas. */
async function readProjectSkill(run: TicketRun, file = `${run.project.name}.md`): Promise<string | null> {
  try {
    return await readFile(join(skillsRepoRoot(run), "skills", "projects", file), "utf8");
  } catch {
    return null;
  }
}
