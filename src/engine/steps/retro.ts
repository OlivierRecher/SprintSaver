/**
 * Amélioration continue des skills (ADR § 10, amendements 7 et 9) : rétro de fin de ticket et recette de lancement
 * de l'application, proposées en patch sur les skills de l'utilisateur (`~/.sprintsaver/skills/`), jamais sur
 * ceux de l'outil. Ni l'une ni l'autre ne bloque.
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { paths, skillsDir } from "../../config/paths.js";
import { CAPTURES_HEADING, launchRecipePatch } from "../../domain/project-skill.js";
import { RetroOutput } from "../../phases/schemas.js";
import { buildRetroPrompt } from "../../phases/prompts.js";
import { log } from "../../log.js";
import type { TicketRun } from "../run.js";
import { errorMessage } from "../util.js";

export async function retro(run: TicketRun): Promise<void> {
  const { config, recorder } = run.deps;
  const st = run.state;
  if (!config.retro.enabled || !run.effort.steps.retro || (st.phase !== "finalized" && st.phase !== "blocked")) return;
  try {
    const workspace = await retroWorkspace(run);
    const summaries = await recorder.readSummaries(run.key);
    const res = await run.runAgent(
      "retro",
      RetroOutput,
      buildRetroPrompt({
        projectName: run.project.name,
        outcome: st.phase === "finalized" ? "finalized" : "blocked",
        blockedReason: st.blockedReason,
        summaries,
        projectSkill: await readUserProjectSkill(run),
        toolSkillsDir: skillsDir(),
      }),
      (o) => [`${o.lessons.length} leçon(s)`, o.patch.trim() ? "patch proposé" : "aucun patch"],
      { worktreePath: workspace },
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
      log.info({ ticket: run.key, patch: patchPath }, `Rétro : patch de skills proposé, à relire puis appliquer (${applyHint(patchPath)})`);
    } else {
      log.info({ ticket: run.key, retro: join(dir, "retro.md") }, `Rétro écrite dans ${join(dir, "retro.md")} (aucun patch proposé)`);
    }
  } catch (err) {
    log.error({ err, ticket: run.key }, `Rétro de ${run.key} en échec : ${errorMessage(err)}`);
  }
}

/**
 * Recette de lancement trouvée par la session de captures : proposée en patch sur la section « Captures
 * d'écran » du skill projet de l'utilisateur, pour que les reviews et captures suivantes repartent de là. Sans
 * effet sur la livraison si l'écriture échoue.
 */
export async function proposeLaunchRecipe(run: TicketRun, recipe: string): Promise<void> {
  if (recipe.trim() === "") return;
  try {
    const patch = launchRecipePatch({
      projectName: run.project.name,
      current: await readUserProjectSkill(run),
      template: (await readIfExists(join(skillsDir(), "projects", "_template.md"))) ?? `# Projet <nom>\n\n${CAPTURES_HEADING}\n`,
      recipe,
    });
    if (!patch) return;
    const dir = paths.run(run.key);
    await mkdir(dir, { recursive: true });
    const patchPath = join(dir, "launch-recipe.patch");
    await writeFile(patchPath, patch, "utf8");
    log.info({ ticket: run.key, patch: patchPath }, `Recette de lancement proposée, à relire puis appliquer (${applyHint(patchPath)})`);
  } catch (err) {
    log.warn({ ticket: run.key, err: errorMessage(err) }, "Recette de lancement non écrite");
  }
}

/**
 * Répertoire de travail de la rétro : une copie des skills de l'utilisateur dans le dossier du run. La session peut
 * y valider son patch (`git apply --check`, mêmes chemins que dans ~/.sprintsaver) sans pouvoir écrire dans la
 * config, l'état ou les skills eux-mêmes.
 */
async function retroWorkspace(run: TicketRun): Promise<string> {
  const workspace = join(paths.run(run.key), "retro-skills");
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const skills = join(userHome(run), "skills");
  if (existsSync(skills)) await cp(skills, join(workspace, "skills"), { recursive: true });
  return workspace;
}

function applyHint(patchPath: string): string {
  return `sprintsaver skills apply ${patchPath}`;
}

function userHome(run: TicketRun): string {
  return run.deps.userHome ?? paths.home();
}

/** `skills/projects/<projet>.md` des skills de l'utilisateur, ou null s'il n'existe pas. */
async function readUserProjectSkill(run: TicketRun): Promise<string | null> {
  return readIfExists(join(userHome(run), "skills", "projects", `${run.project.name}.md`));
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}
