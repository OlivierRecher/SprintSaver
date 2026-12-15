/**
 * Session agent d'un ticket, lue dans son transcript (`runs/<clé>/<phase>-<itération>.jsonl`) : la plus récente,
 * et ses derniers appels d'outils. Lecture seule ; seule la fin du fichier est lue.
 */
import { open, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";

export interface SessionAction {
  /** Outil appelé, tel qu'affiché (« Bash », « Edit », « GitLab »…). */
  tool: string;
  /** Ce sur quoi il porte : commande, fichier, motif. */
  detail: string;
  at?: string;
}

export interface SessionInfo {
  phase: string;
  iteration: number;
  startedAt?: string;
  /** Dernière écriture du transcript (ISO). */
  lastAt: string;
  /** Derniers appels d'outils, le plus récent d'abord. */
  actions: SessionAction[];
}

const TRANSCRIPT = /^([a-z-]+)-(\d+)\.jsonl$/;
/** Octets lus à la fin du transcript : de quoi couvrir les derniers appels sans lire des mégaoctets. */
const TAIL_BYTES = 256 * 1024;

/** Transcript le plus récemment écrit du dossier, ou null. */
export async function latestTranscript(
  runDir: string,
): Promise<{ file: string; phase: string; iteration: number; mtimeMs: number } | null> {
  let names: string[];
  try {
    names = await readdir(runDir);
  } catch {
    return null;
  }
  let best: { file: string; phase: string; iteration: number; mtimeMs: number } | null = null;
  for (const name of names) {
    const m = TRANSCRIPT.exec(name);
    if (!m?.[1] || !m[2]) continue;
    const file = join(runDir, name);
    const st = await stat(file).catch(() => null);
    if (!st) continue;
    if (!best || st.mtimeMs > best.mtimeMs) best = { file, phase: m[1], iteration: Number(m[2]), mtimeMs: st.mtimeMs };
  }
  return best;
}

async function readTail(file: string, bytes: number): Promise<{ text: string; truncated: boolean }> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    return { text: buf.toString("utf8"), truncated: start > 0 };
  } finally {
    await fh.close();
  }
}

function oneLine(text: string, max = 90): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Libellé court d'un appel d'outil ; null pour les outils sans intérêt à l'écran. */
export function describeToolUse(name: string, input: Record<string, unknown>, cwd?: string): SessionAction | null {
  const str = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const path = (key: string) => {
    const p = str(key);
    if (!p) return "";
    if (cwd && p.startsWith(cwd)) return relative(cwd, p) || ".";
    return p;
  };
  switch (name) {
    case "Bash":
      return { tool: "Bash", detail: oneLine(str("description") || str("command")) };
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
      return { tool: name, detail: path("file_path") };
    case "NotebookEdit":
      return { tool: "Edit", detail: path("notebook_path") };
    case "Grep":
    case "Glob":
      return { tool: name, detail: oneLine(str("pattern"), 60) };
    case "WebFetch":
      return { tool: "Web", detail: oneLine(str("url"), 60) };
    case "WebSearch":
      return { tool: "Web", detail: oneLine(str("query"), 60) };
    case "Task":
    case "Agent":
      return { tool: "Sous-agent", detail: oneLine(str("description") || str("prompt"), 60) };
    case "StructuredOutput":
      return { tool: "Fin", detail: "rend son résultat" };
    case "TodoWrite":
    case "ToolSearch":
      return null;
    default: {
      if (name.startsWith("mcp__gitlab__")) return { tool: "GitLab", detail: name.slice("mcp__gitlab__".length).replace(/_/g, " ") };
      if (name.startsWith("mcp__claude-in-chrome__") || name.startsWith("mcp__chrome")) {
        return { tool: "Chrome", detail: oneLine(str("url") || name.split("__").pop() || "", 60) };
      }
      return { tool: name.startsWith("mcp__") ? (name.split("__").pop() ?? name) : name, detail: "" };
    }
  }
}

/** Derniers appels d'outils d'un transcript (texte JSONL), le plus récent d'abord. */
export function parseSessionTail(text: string, limit: number): { actions: SessionAction[]; startedAt?: string; cwd?: string } {
  let startedAt: string | undefined;
  let cwd: string | undefined;
  const actions: SessionAction[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // première ligne coupée par la lecture de la fin, ou ligne en cours d'écriture
    }
    if (record.type === "sprintsaver_session_start" && typeof record.at === "string") startedAt = record.at;
    if (record.type === "system" && record.subtype === "init" && typeof record.cwd === "string") cwd = record.cwd;
    if (record.type !== "assistant") continue;
    const message = record.message as { content?: unknown } | undefined;
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content as Record<string, unknown>[]) {
      if (block.type !== "tool_use" || typeof block.name !== "string") continue;
      const action = describeToolUse(block.name, (block.input as Record<string, unknown>) ?? {}, cwd);
      if (action) actions.push({ ...action, ...(typeof record.timestamp === "string" ? { at: record.timestamp } : {}) });
    }
  }
  return { actions: actions.slice(-limit).reverse(), ...(startedAt ? { startedAt } : {}), ...(cwd ? { cwd } : {}) };
}

/** Dernière session du dossier de runs, avec ses derniers appels d'outils. */
export async function readLatestSession(runDir: string, limit = 5): Promise<SessionInfo | null> {
  const latest = await latestTranscript(runDir);
  if (!latest) return null;
  let tail: { text: string; truncated: boolean };
  try {
    tail = await readTail(latest.file, TAIL_BYTES);
  } catch {
    return null;
  }
  // Le début du fichier porte l'heure de démarrage et le dossier de travail : relu s'il a été coupé.
  let head: { startedAt?: string; cwd?: string } = {};
  if (tail.truncated) {
    const fh = await open(latest.file, "r");
    try {
      const buf = Buffer.alloc(8192);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      head = parseSessionTail(buf.subarray(0, bytesRead).toString("utf8"), 0);
    } finally {
      await fh.close();
    }
  }
  const parsed = parseSessionTail(
    (head.cwd ? `${JSON.stringify({ type: "system", subtype: "init", cwd: head.cwd })}\n` : "") + tail.text,
    limit,
  );
  const startedAt = head.startedAt ?? parsed.startedAt;
  return {
    phase: latest.phase,
    iteration: latest.iteration,
    ...(startedAt ? { startedAt } : {}),
    lastAt: new Date(latest.mtimeMs).toISOString(),
    actions: parsed.actions,
  };
}
