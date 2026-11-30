/**
 * Ce que les plugins installés apportent au moteur (contrat `Extensions`). Les commandes `events` tournent dans le
 * dossier du plugin, l'événement en JSON sur l'entrée standard, avec un délai fixe ; un échec est journalisé et
 * n'affecte jamais le ticket.
 */
import { execa } from "execa";
import type { Extensions, TicketEvent } from "../contracts.js";
import { log } from "../log.js";
import { projectCommandEnv } from "../process-env.js";
import type { EventHook, PluginSet } from "./registry.js";

export const EVENT_TIMEOUT_MS = 30_000;

export type HookRunner = (hook: EventHook, event: TicketEvent) => Promise<void>;

export function createExtensions(set: PluginSet, runHook: HookRunner = runEventHook): Extensions {
  return {
    checks: (project) => set.checks(project),
    reviewers: (project) => set.reviewers(project),
    async emit(event) {
      for (const hook of set.hooks(event.project, event.event)) {
        try {
          await runHook(hook, event);
        } catch (err) {
          log.warn({ err, plugin: hook.plugin, event: event.event }, `Plugin ${hook.plugin} : commande de « ${event.event} » en échec`);
        }
      }
    },
  };
}

/** Aucun plugin : rien à lancer. */
export const NO_EXTENSIONS: Extensions = {
  checks: () => [],
  reviewers: () => [],
  emit: async () => {},
};

async function runEventHook(hook: EventHook, event: TicketEvent): Promise<void> {
  const res = await execa(hook.run, {
    shell: true,
    cwd: hook.dir,
    input: JSON.stringify(event),
    all: true,
    reject: false,
    timeout: EVENT_TIMEOUT_MS,
    cleanup: true,
    extendEnv: false,
    env: { ...projectCommandEnv(), SPRINTSAVER_EVENT: event.event },
  });
  if (res.timedOut) throw new Error(`délai de ${EVENT_TIMEOUT_MS / 1000} s dépassé`);
  if (res.exitCode !== 0) throw new Error(`code de sortie ${res.exitCode} : ${String(res.all ?? "").slice(-500)}`);
}
