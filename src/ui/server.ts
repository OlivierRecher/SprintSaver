/**
 * Serveur HTTP de l'interface de suivi (ADR, amendement 11). Sert la page, son fragment rafraîchi et ses fichiers
 * statiques sur l'hôte local, et poste sur GitLab le commentaire d'une action.
 *
 * Défenses : réponse seulement aux noms d'hôte locaux (contre le DNS rebinding), envoi d'action seulement avec
 * le jeton de la page (une autre page du navigateur ne peut pas le lire) et une origine locale, CSP stricte.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { log } from "../log.js";
import { errorMessage } from "../engine/util.js";
import { ActionError } from "./actions.js";

export interface ActionRequest {
  key: string;
  action: string;
  phase?: string;
  text?: string;
}

export interface UiHandlers {
  /** Page complète. */
  page(): Promise<string>;
  /** Contenu rafraîchi de la page (élément principal). */
  main(): Promise<string>;
  /** Page d'un ticket, ou null s'il est inconnu. */
  ticket(key: string): Promise<string | null>;
  /** Poste le commentaire de l'action ; renvoie ce qui a été envoyé. */
  act(req: ActionRequest): Promise<{ label: string }>;
}

export interface UiServerOptions {
  handlers: UiHandlers;
  /** Dossier des fichiers statiques (`ui/`). */
  assetsDir: string;
  /** Jeton de la page, exigé pour envoyer une action. */
  token: string;
}

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const MAX_BODY = 16 * 1024;

function isLocalHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());
}

function isLocalOrigin(origin: string | undefined, port: number): boolean {
  if (origin === undefined) return true;
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`].includes(origin.toLowerCase());
}

function sameToken(a: string | undefined, b: string): boolean {
  if (typeof a !== "string") return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": CSP,
    ...extra,
  });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  send(res, status, JSON.stringify(data), "application/json; charset=utf-8");
}

/** HTML avec ETag : 304 si le navigateur a déjà cette version (rafraîchissement sans changement). */
function sendHtml(req: IncomingMessage, res: ServerResponse, html: string): void {
  const etag = `"${createHash("sha1").update(html).digest("base64url")}"`;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { ETag: etag, "Cache-Control": "no-store" });
    res.end();
    return;
  }
  send(res, 200, html, "text/html; charset=utf-8", { ETag: etag });
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new ActionError("Requête trop volumineuse.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseAction(raw: string): ActionRequest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ActionError("Requête illisible.");
  }
  const d = data as Record<string, unknown>;
  if (typeof d.key !== "string" || typeof d.action !== "string") throw new ActionError("Requête incomplète.");
  return {
    key: d.key,
    action: d.action,
    ...(typeof d.phase === "string" ? { phase: d.phase } : {}),
    ...(typeof d.text === "string" ? { text: d.text } : {}),
  };
}

export function createUiServer(opts: UiServerOptions): Server {
  const root = normalize(opts.assetsDir + sep);

  async function serveAsset(res: ServerResponse, path: string): Promise<void> {
    const file = normalize(join(root, decodeURIComponent(path)));
    const type = TYPES[extname(file)];
    if (!file.startsWith(root) || !type) return send(res, 404, "Introuvable", "text/plain; charset=utf-8");
    try {
      const body = await readFile(file);
      send(res, 200, body, type, { "Cache-Control": "no-cache" });
    } catch {
      send(res, 404, "Introuvable", "text/plain; charset=utf-8");
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
    if (!isLocalHost(req.headers.host, port)) return send(res, 403, "Hôte refusé", "text/plain; charset=utf-8");
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const method = req.method ?? "GET";

    if (method === "POST" && url.pathname === "/api/actions") {
      if (!isLocalOrigin(req.headers.origin, port)) return sendJson(res, 403, { error: "Origine refusée." });
      if (!sameToken(req.headers["x-sprintsaver-token"] as string | undefined, opts.token)) {
        return sendJson(res, 403, { error: "Jeton de la page manquant ou périmé : recharge la page." });
      }
      if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return sendJson(res, 415, { error: "JSON attendu." });
      try {
        const done = await opts.handlers.act(parseAction(await readBody(req)));
        return sendJson(res, 200, { ok: true, label: done.label });
      } catch (err) {
        if (err instanceof ActionError) return sendJson(res, 400, { error: err.message });
        log.warn({ err }, `Interface : action en échec (${errorMessage(err)})`);
        return sendJson(res, 502, { error: `GitLab n'a pas accepté le commentaire : ${errorMessage(err).slice(0, 300)}` });
      }
    }

    if (method !== "GET" && method !== "HEAD") return send(res, 405, "Méthode refusée", "text/plain; charset=utf-8");
    if (url.pathname === "/")
      return sendHtml(req, res, url.searchParams.has("main") ? await opts.handlers.main() : await opts.handlers.page());
    if (url.pathname.startsWith("/assets/")) return serveAsset(res, url.pathname.slice("/assets/".length));
    const ticket = /^\/t\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(url.pathname);
    if (ticket?.[1]) {
      const html = await opts.handlers.ticket(ticket[1]);
      return html === null ? send(res, 404, "Ticket inconnu", "text/plain; charset=utf-8") : sendHtml(req, res, html);
    }
    return send(res, 404, "Introuvable", "text/plain; charset=utf-8");
  }

  const server = createServer((req, res) => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    handle(req, res, port).catch((err) => {
      log.warn({ err, url: req.url }, `Interface : requête en échec (${errorMessage(err)})`);
      if (!res.headersSent) send(res, 500, "Erreur interne : voir le journal de SprintSaver.", "text/plain; charset=utf-8");
      else res.end();
    });
  });
  return server;
}
