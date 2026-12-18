/** Fonctions pures du client GitHub (testées sans réseau). */
import { createHash } from "node:crypto";
import type { PipelineStatus } from "../contracts.js";
import { stripAnsi } from "../gitlab/util.js";

// ---------------------------------------------------------------------------
// GitHub Actions
// ---------------------------------------------------------------------------

/** Run de workflow (sous-ensemble utile de l'API REST). */
export interface RawRun {
  id: number;
  name?: string | null;
  workflow_id: number;
  head_sha: string;
  head_branch?: string | null;
  event: string;
  /** queued, in_progress, completed, waiting, requested, pending. */
  status: string | null;
  /** success, failure, cancelled, skipped, neutral, timed_out, action_required, stale, startup_failure. */
  conclusion: string | null;
  html_url: string;
  run_attempt?: number;
  created_at?: string;
}

/** Conclusions d'un run ou d'un job qui comptent comme un échec. */
export const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);

/** Événements d'une pull request : exclus du relevé de la branche par défaut. */
const PR_EVENTS = new Set(["pull_request", "pull_request_target", "pull_request_review", "pull_request_review_comment"]);

export function isPullRequestEvent(event: string): boolean {
  return PR_EVENTS.has(event);
}

/**
 * Un run par workflow et par événement (le plus récent) : un même commit poussé deux fois, ou relancé à la main
 * (`workflow_dispatch`), ne compte qu'une fois par workflow et par déclencheur.
 */
export function dedupeRuns(runs: RawRun[]): RawRun[] {
  const latest = new Map<string, RawRun>();
  for (const r of runs) {
    const key = `${r.workflow_id}:${r.event}`;
    const cur = latest.get(key);
    if (!cur || r.id > cur.id) latest.set(key, r);
  }
  return [...latest.values()].sort((a, b) => a.id - b.id);
}

/** Un run attend une approbation d'environnement (`waiting`) : il ne repartira pas sans humain. */
function runIsFinal(r: RawRun): boolean {
  return r.status === "completed" || r.status === "waiting";
}

/**
 * Statut agrégé des runs d'un commit, dans le vocabulaire des pipelines (contracts.ts) :
 * - un run encore actif → `running` (au moins un en cours) ou `pending` ;
 * - tous terminés : un échec (failure, timed_out, startup_failure) → `failed` ; sinon une annulation → `canceled` ;
 *   un run en attente d'approbation ou d'action (`waiting`, `action_required`, `stale`) → `manual` (fin sans
 *   échec, comme un job manuel GitLab) ; tous sautés → `skipped` ; sinon `success` (neutral compris).
 */
export function aggregateRunStatus(runs: RawRun[]): PipelineStatus {
  if (runs.length === 0) return "pending";
  if (!runs.every(runIsFinal)) return runs.some((r) => r.status === "in_progress") ? "running" : "pending";
  const conclusions = runs.map((r) => (r.status === "waiting" ? "waiting" : (r.conclusion ?? "")));
  if (conclusions.some((c) => FAILED_CONCLUSIONS.has(c))) return "failed";
  if (conclusions.some((c) => c === "cancelled")) return "canceled";
  if (conclusions.some((c) => c === "waiting" || c === "action_required" || c === "stale")) return "manual";
  if (conclusions.every((c) => c === "skipped")) return "skipped";
  return "success";
}

const ACTIONS_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/gm;

/** Log d'un job Actions lisible : sans horodatage de ligne, marqueurs de groupe ni séquences ANSI. */
export function cleanActionsLog(raw: string): string {
  return stripAnsi(raw.replace(/^﻿/, ""))
    .replace(ACTIONS_TIMESTAMP, "")
    .replace(/^##\[(?:group|endgroup)\]/gm, "")
    .replace(/^##\[(error|warning|notice)\]/gm, (_m, kind: string) => `${kind}: `);
}

// ---------------------------------------------------------------------------
// Commentaires et réactions
// ---------------------------------------------------------------------------

/**
 * Réaction GitHub pour un emoji GitLab demandé par le moteur. GitHub n'offre que huit réactions : ✅ devient 👍,
 * ❌ 😕 et ⛔ 👎 ; tout autre emoji 👀.
 */
/**
 * Hôte à qui le jeton peut être envoyé pour lire une image : l'instance et ses sous-domaines (pièces jointes, médias),
 * plus `*.githubusercontent.com` pour github.com. Jamais l'hôte d'une autre instance.
 */
export function isInstanceImageHost(webUrl: string, host: string): boolean {
  const base = new URL(webUrl).host.toLowerCase();
  const h = host.toLowerCase();
  if (h === base || h.endsWith(`.${base}`)) return true;
  return base === "github.com" && (h === "githubusercontent.com" || h.endsWith(".githubusercontent.com"));
}

export function reactionFor(emoji: string): string {
  switch (emoji) {
    case "white_check_mark":
    case "heavy_check_mark":
    case "thumbsup":
      return "+1";
    case "x":
    case "warning":
      return "confused";
    case "no_entry":
    case "no_entry_sign":
    case "thumbsdown":
      return "-1";
    case "tada":
      return "hooray";
    case "rocket":
    case "heart":
    case "eyes":
    case "laugh":
      return emoji;
    default:
      return "eyes";
  }
}

const DRAFT_TITLE = /^\s*(?:\[draft\]|\(draft\)|draft:|\[wip\]|wip:)\s*/i;

/** Titre sans préfixe de brouillon (« Draft: », « [Draft] », « [WIP] »…), éventuellement répété. */
export function stripGitHubDraftPrefix(title: string): string {
  let t = title;
  while (DRAFT_TITLE.test(t)) t = t.replace(DRAFT_TITLE, "");
  return t.trim();
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

function decodeHtmlAttr(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** Sources `<img src>` absolues (http/https) d'un HTML rendu par GitHub, dédoublonnées. */
export function htmlImageSources(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(["'])(.*?)\1/gi)) {
    const src = decodeHtmlAttr(m[2]!.trim());
    if (/^https?:\/\//i.test(src)) out.add(src);
  }
  return [...out];
}

/** Images d'un markdown (`![…](url)` et `<img src>`), URL absolues seulement, dédoublonnées. */
export function markdownImageUrls(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?(https?:\/\/[^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/gi)) out.add(m[1]!);
  for (const src of htmlImageSources(text)) out.add(src);
  return [...out];
}

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "image/avif": ".avif",
};

/** Nom de fichier local sûr pour une image téléchargée : empreinte de l'URL, nom lisible, extension du type. */
export function imageFileName(url: string, contentType: string | null): string {
  const hash = createHash("sha1").update(url).digest("hex").slice(0, 8);
  let base = "image";
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop();
    if (last) base = decodeURIComponent(last);
  } catch {
    // URL illisible : nom générique
  }
  base = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "image";
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = EXT_BY_TYPE[type];
  if (ext && !base.toLowerCase().endsWith(ext) && !(ext === ".jpg" && /\.jpe?g$/i.test(base))) base = `${base}${ext}`;
  return `${hash}-${base}`.slice(0, 120);
}
