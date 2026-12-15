/** `sprintsaver ui` : interface de suivi dans le navigateur (ADR, amendement 11). Lecture seule, sauf les actions demandées. */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { buildUiApp } from "../app.js";
import { loadConfig } from "../config/load.js";
import { paths, toolRoot } from "../config/paths.js";
import { lockHolder } from "../state/lock.js";
import { createActionsStatus, createDashboard } from "../ui/dashboard.js";
import { createQueueSource } from "../ui/queue-source.js";
import { createUiServer } from "../ui/server.js";
import { readLatestSession } from "../ui/session.js";

export const DEFAULT_UI_PORT = 7420;
/** Ports essayés à la suite du port par défaut quand il est pris. */
const PORT_ATTEMPTS = 10;

export interface UiOptions {
  port?: number;
  open: boolean;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd as string, args as string[], { stdio: "ignore", detached: true })
      .on("error", () => undefined)
      .unref();
  } catch {
    // Pas de navigateur : l'adresse est affichée dans le terminal.
  }
}

export async function uiCommand(opts: UiOptions): Promise<void> {
  const config = await loadConfig();
  const app = buildUiApp(config);
  // Jeton de la page : seule une page servie par ce processus peut envoyer une action.
  const token = randomBytes(24).toString("base64url");
  const queue = createQueueSource({ config, gitlab: app.gitlab, ttlMs: Math.min(config.pollIntervalSec, 60) * 1000 });
  const dashboard = createDashboard({
    config,
    store: app.store,
    recorder: app.recorder,
    commandStore: app.commandStore,
    gitlab: app.gitlab,
    queue,
    lock: () => lockHolder(),
    session: (key) => readLatestSession(paths.run(key)),
    retro: (key) => readFile(join(paths.run(key), "retro.md"), "utf8").catch(() => null),
    actionsStatus: createActionsStatus({ config, gitlab: app.gitlab }),
    token,
  });
  const server = createUiServer({ handlers: dashboard, assetsDir: join(toolRoot(), "ui"), token });

  let port = opts.port ?? DEFAULT_UI_PORT;
  for (let attempt = 0; ; attempt++) {
    try {
      port = await listen(server, port);
      break;
    } catch (err) {
      const inUse = (err as NodeJS.ErrnoException).code === "EADDRINUSE";
      if (!inUse || opts.port !== undefined || attempt + 1 >= PORT_ATTEMPTS) {
        throw new Error(inUse ? `Le port ${port} est déjà pris : choisis-en un autre avec --port.` : (err as Error).message);
      }
      port++;
    }
  }

  const url = `http://127.0.0.1:${port}/`;
  console.log(`Interface de suivi : ${url}  (Ctrl+C pour arrêter)`);
  if (opts.open) openBrowser(url);

  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      server.close(() => resolve());
      server.closeAllConnections();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
}
