/** Point de composition : seul module qui importe les implémentations concrètes. */
import type { AgentRunner, CommandStore, GitLabApi, GitOps, RunRecorder, StateStore } from "./contracts.js";
import type { Config } from "./config/schema.js";
import { createForgeApi, forgeToken, gitBasicUser } from "./forge/connect.js";
import { paths } from "./config/paths.js";
import { createGitOps } from "./git/gitops.js";
import { createStateStore } from "./state/store.js";
import { createCommandStore } from "./state/commands.js";
import { createCommandService, type CommandService } from "./engine/commands.js";
import { createRunRecorder, purgeOldRuns } from "./state/runs.js";
import { createAgentRunner } from "./agent/runner.js";
import { agentSmokeTest } from "./agent/smoke.js";
import { createTicketProcessor, type TicketProcessor, type TicketProcessorDeps } from "./engine/processor.js";
import { isolatedDeps } from "./engine/isolated.js";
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

export interface AppOptions {
  /** `run --isolated` (ADR, amendement 15). */
  isolated?: { report: (message: string) => void };
}

export function buildApp(config: Config, opts: AppOptions = {}): App {
  // Connexion de glab ou de gh selon la forge (ADR, amendements 2 et 12) ; le client garde le nom `gitlab` du port.
  const token = forgeToken(config.forge);
  const gitlab = createForgeApi(config, token);
  const git = createGitOps({
    token,
    basicUser: gitBasicUser(config.forge.kind),
    authorName: config.git.authorName,
    authorEmail: config.git.authorEmail,
  });
  const plugins = loadPlugins();
  for (const e of plugins.errors) log.warn({ plugin: e.entry }, `Plugin « ${e.entry} » ignoré : ${e.message}`);
  const extensions = createExtensions(plugins);
  const agent = createAgentRunner({ config, gitlab, skillLayers: plugins.skillLayers });
  const store = createStateStore(opts.isolated ? paths.isolatedStateDir() : paths.stateDir());
  const recorder = createRunRecorder();
  const commandStore = createCommandStore();
  const commands = createCommandService({ config, gitlab, git, store, commandStore });
  const deps: TicketProcessorDeps = { config, gitlab, git, agent, store, recorder, commandStore, extensions };
  const processor = createTicketProcessor(opts.isolated ? isolatedDeps(deps, opts.isolated.report) : deps);
  return { config, gitlab, git, agent, store, recorder, commandStore, commands, processor, plugins, purgeOldRuns };
}

/** Session agent de test (doctor --smoke). */
export function runAgentSmokeTest(cwd: string): ReturnType<typeof agentSmokeTest> {
  return agentSmokeTest(cwd);
}
