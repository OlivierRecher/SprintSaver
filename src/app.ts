/** Point de composition : seul module qui importe les implémentations concrètes. */
import type { AgentRunner, CommandStore, GitLabApi, GitOps, RunRecorder, StateStore } from "./contracts.js";
import type { Config } from "./config/schema.js";
import { createGitLabApi } from "./gitlab/api.js";
import { glabToken, hostOf } from "./gitlab/glab-auth.js";
import { createGitOps } from "./git/gitops.js";
import { createStateStore } from "./state/store.js";
import { createCommandStore } from "./state/commands.js";
import { createCommandService, type CommandService } from "./engine/commands.js";
import { createRunRecorder, purgeOldRuns } from "./state/runs.js";
import { createAgentRunner } from "./agent/runner.js";
import { agentSmokeTest } from "./agent/smoke.js";
import { createTicketProcessor, type TicketProcessor } from "./engine/processor.js";
import { loadPlugins, type PluginSet } from "./plugins/registry.js";
import { createExtensions } from "./plugins/extensions.js";
import { log } from "./log.js";

export interface App {
  config: Config;
  gitlab: GitLabApi;
  git: GitOps;
  agent: AgentRunner;
  store: StateStore;
  recorder: RunRecorder;
  commandStore: CommandStore;
  commands: CommandService;
  processor: TicketProcessor;
  plugins: PluginSet;
  purgeOldRuns: (days: number) => Promise<unknown>;
}

export function buildApp(config: Config): App {
  const token = glabToken(hostOf(config.gitlab.url));
  const gitlab = createGitLabApi(config, {}, token);
  const git = createGitOps({
    token,
    authorName: config.git.authorName,
    authorEmail: config.git.authorEmail,
  });
  const plugins = loadPlugins();
  for (const e of plugins.errors) log.warn({ plugin: e.entry }, `Plugin « ${e.entry} » ignoré : ${e.message}`);
  const extensions = createExtensions(plugins);
  const agent = createAgentRunner({ config, gitlab, skillLayers: plugins.skillLayers });
  const store = createStateStore();
  const recorder = createRunRecorder();
  const commandStore = createCommandStore();
  const commands = createCommandService({ config, gitlab, git, store, commandStore });
  const processor = createTicketProcessor({ config, gitlab, git, agent, store, recorder, commandStore, extensions });
  return { config, gitlab, git, agent, store, recorder, commandStore, commands, processor, plugins, purgeOldRuns };
}

/** Ce que lit l'interface de suivi (`sprintsaver ui`) : les fichiers locaux, et GitLab par la connexion glab. */
export interface UiApp {
  config: Config;
  gitlab: GitLabApi;
  store: StateStore;
  recorder: RunRecorder;
  commandStore: CommandStore;
}

export function buildUiApp(config: Config): UiApp {
  // Le jeton n'est lu qu'au premier appel : sans glab, la page reste lisible et signale la file et les actions indisponibles.
  const gitlab = createGitLabApi(config, {}, glabToken(hostOf(config.gitlab.url)));
  return { config, gitlab, store: createStateStore(), recorder: createRunRecorder(), commandStore: createCommandStore() };
}

/** Session agent de test (doctor --smoke). */
export function runAgentSmokeTest(cwd: string): ReturnType<typeof agentSmokeTest> {
  return agentSmokeTest(cwd);
}
