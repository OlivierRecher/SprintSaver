import { ConfigError, findProject, loadConfig } from "../config/load.js";
import type { Config, ProjectConfig } from "../config/schema.js";
import type { TicketEffort } from "../config/effort.js";
import { paths, ticketKey } from "../config/paths.js";
import { buildApp } from "../app.js";
import { InvalidRunOption } from "../engine/errors.js";
import { installStopHandler } from "../engine/stop.js";
import { log } from "../log.js";
import { acquireGlobalLock } from "../state/lock.js";
import { createStateStore } from "../state/store.js";

export interface RunOptions {
  acceptCi?: boolean;
  effort?: TicketEffort;
  isolated?: boolean;
  config?: string;
}

/** Analyse `<projet>#<iid>`. */
export function parseTicketRef(ref: string): { projectName: string; iid: number } {
  const m = /^([^#\s]+)#(\d+)$/.exec(ref.trim());
  if (!m?.[1] || !m[2]) throw new ConfigError(`Référence de ticket invalide : « ${ref} » (attendu : <projet>#<iid>, ex. mon-projet#42)`);
  return { projectName: m[1], iid: Number(m[2]) };
}

export function resolveTicket(config: Config, ref: string): { project: ProjectConfig; iid: number } {
  const trimmed = ref.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    const { projectName, iid } = parseTicketRef(trimmed);
    return { project: findProject(config, projectName), iid };
  }
  const url = new URL(trimmed);
  const m = /^\/(.+?)\/(?:-\/)?(?:issues|work_items)\/(\d+)\/?$/.exec(url.pathname);
  if (!m?.[1] || !m[2]) throw new ConfigError(`URL de ticket non reconnue : « ${ref} » (attendu : …/<projet>/-/issues/<iid>)`);
  const path = decodeURIComponent(m[1]);
  const forgeHost = new URL(config.forge.url).host.toLowerCase();
  if (url.host.toLowerCase() !== forgeHost)
    throw new ConfigError(
      `Ticket sur ${url.host}, mais la config vise ${forgeHost} : utilisez --config avec une config de cette instance.`,
    );
  const project = config.projects.find((p) => p.path.toLowerCase() === path.toLowerCase());
  if (!project) {
    const projectUrl = `${url.origin}/${path}`;
    throw new ConfigError(
      [
        `Projet ${path} absent de la config.`,
        "Pour l'essayer sans rien écrire sur la forge :",
        `  sprintsaver init --dry-run --project ${projectUrl} --output <fichier>`,
        `  sprintsaver run --isolated --config <fichier> ${trimmed}`,
      ].join("\n"),
    );
  }
  return { project, iid: Number(m[2]) };
}

export async function assertSingleMode(key: string, isolated: boolean): Promise<void> {
  const other = await createStateStore(isolated ? paths.stateDir() : paths.isolatedStateDir()).load(key);
  if (!other) return;
  if (isolated)
    throw new InvalidRunOption(`${key} est déjà traité par SprintSaver hors mode isolé (phase « ${other.phase} ») : --isolated refusé.`);
  throw new InvalidRunOption(
    `${key} a un passage isolé (phase « ${other.phase} ») : relancez avec --isolated, ou supprimez ${paths.isolatedStateDir()}/${key}.json pour le traiter normalement.`,
  );
}

export async function runCommand(ref: string, opts: RunOptions = {}): Promise<void> {
  const config = await loadConfig(opts.config);
  const { project, iid } = resolveTicket(config, ref);
  const isolated = opts.isolated === true;
  const key = ticketKey(project.name, iid);
  await assertSingleMode(key, isolated);
  const lock = acquireGlobalLock({ command: `run ${key}${isolated ? " --isolated" : ""}` });
  const app = buildApp(config, isolated ? { isolated: { report: (message) => log.info(`Mode isolé, ${message}`) } } : {});
  const stop = installStopHandler();
  try {
    const state = await app.processor.process(project, iid, {
      manual: true,
      signal: stop.signal,
      abortNow: stop.immediateSignal,
      acceptCi: opts.acceptCi,
      effort: opts.effort,
      isolated,
    });
    const out: string[] = [`${state.key} : ${state.phase}`];
    if (state.phase === "blocked") out.push(`Bloqué : ${state.blockedReason ?? "?"}`, `Worktree conservé : ${state.worktreePath}`);
    if (state.mrUrl) out.push(`MR : ${state.mrUrl}`);
    if (state.phase !== "blocked" && state.phase !== "finalized") out.push("Interrompu : relancez la même commande pour reprendre.");
    if (isolated) out.push("Mode isolé : aucun label, statut ni commentaire posé sur le ticket.");
    console.log(out.join("\n"));
    if (state.phase === "blocked") process.exitCode = 2;
  } finally {
    stop.dispose();
    lock.release();
  }
}
