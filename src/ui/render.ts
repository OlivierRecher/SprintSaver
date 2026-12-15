/**
 * HTML de l'interface de suivi, rendu côté serveur à partir de l'instantané (ADR, amendement 11). Toute donnée
 * passe par `esc`. Le contenu de `<main id="app">` est aussi servi seul (`renderMain`) pour le rafraîchissement.
 * Système visuel : DESIGN.md. La couleur d'action (orange) ne sert qu'aux boutons qui agissent.
 */
import type { PhaseSummary, TicketPhase, TicketState } from "../contracts.js";
import { RETRY_PHASE_LABELS, type UiAction } from "./actions.js";
import { ago, clock, cost, duration, esc, inline, plural } from "./format.js";
import type { PendingView, QueueItemView, Snapshot, StageView, TicketView } from "./snapshot.js";
import type { SessionAction, SessionInfo } from "./session.js";

export interface PageOptions {
  token: string;
}

export interface TicketDetailInput {
  state: TicketState;
  summaries: PhaseSummary[];
  retro: string | null;
}

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/** Étapes du moteur → vocabulaire d'une équipe de développement. */
const STAGE_LABELS: Record<string, string> = {
  Analyse: "Analyse",
  Tests: "Tests",
  Code: "Développement",
  Review: "Code review",
  CI: "CI",
  Livraison: "Livraison",
};

const BLOCKED_AT: Record<string, string> = {
  Analyse: "à l'analyse",
  Tests: "à l'écriture des tests",
  Code: "en développement",
  Review: "en code review",
  CI: "en CI",
  Livraison: "à la livraison",
};

/** Phase du moteur en cours d'exécution → ce que fait SprintSaver. */
const RUNNING_LABELS: Record<TicketPhase, string> = {
  picked: "Prise en charge",
  prepared: "Préparation du worktree",
  analysed: "Analyse du ticket",
  tests_written: "Écriture des tests d'acceptation",
  implemented: "Développement",
  tests_green: "Boucle tests / correctifs",
  reviewed: "Code review",
  pushed: "Push et ouverture de la MR",
  ci_green: "Pipeline CI",
  finalized: "Livraison : rebase et rédaction de la MR",
  blocked: "Bloqué",
};

/** Session agent (phase du transcript) → libellé. */
const SESSION_LABELS: Record<string, string> = {
  analyse: "analyse",
  "write-tests": "écriture des tests",
  implement: "développement",
  "test-fix": "correction des tests",
  review: "code review",
  "review-fix": "correction de la review",
  "verify-criteria": "vérification des critères",
  "ci-fix": "correction de la CI",
  rework: "retouche de la MR",
  "rebase-fix": "résolution des conflits",
  "mr-writeup": "rédaction de la MR",
  "ui-captures": "captures d'écran",
  retro: "rétro",
};

const OUTCOME_LABELS: Record<PhaseSummary["outcome"], string> = { ok: "ok", retry: "à refaire", blocked: "bloqué", error: "erreur" };

// ---------------------------------------------------------------------------
// Icônes : un jeu dessiné, trait constant (sprite inséré une fois dans la page)
// ---------------------------------------------------------------------------

const SYMBOLS: Record<string, string> = {
  live: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
  off: '<circle cx="12" cy="12" r="8"/><path d="M9.5 9v6M14.5 9v6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  progress: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  todo: '<circle cx="12" cy="12" r="7.5"/>',
  blocked: '<path d="M8.5 3.5h7l5 5v7l-5 5h-7l-5-5v-7z"/><path d="M8.5 12h7"/>',
  pause: '<circle cx="12" cy="12" r="8"/><path d="M10 9v6M14 9v6"/>',
  loop: '<path d="M4.5 12a7.5 7.5 0 0 1 13-5.1M19.5 12a7.5 7.5 0 0 1-13 5.1"/><path d="M18 3.5v3.8h-3.8M6 20.5v-3.8h3.8"/>',
  branch:
    '<circle cx="7" cy="5.5" r="2"/><circle cx="7" cy="18.5" r="2"/><circle cx="17" cy="7.5" r="2"/><path d="M7 7.5v9M17 9.5c0 4-4 4.5-8.5 7.5"/>',
  term: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="m8 10 2.5 2.5L8 15M13 15h3.5"/>',
  pen: '<path d="M5 19h3.5L19 8.5 15.5 5 5 15.5z"/><path d="m13.5 7 3.5 3.5"/>',
  doc: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M10 12.5h5M10 16h5"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
  plan: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4"/><path d="m9.5 14 2 2 3.5-4"/>',
  mr: '<circle cx="6.5" cy="6" r="2"/><circle cx="6.5" cy="18" r="2"/><circle cx="17.5" cy="18" r="2"/><path d="M6.5 8v8M17.5 16V10a3 3 0 0 0-3-3h-3.5"/><path d="m13 5-2 2 2 2"/>',
  done: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.5 2.5 4.5-5"/>',
  up: '<path d="M6 4.5h12M12 20V9M7.5 13 12 8.5l4.5 4.5"/>',
  ext: '<path d="M10 5H5.5v13.5H19V14M13.5 4.5h6v6M19.5 4.5 11 13"/>',
  agent: '<rect x="4.5" y="6.5" width="15" height="12" rx="3.5"/><path d="M12 3.5v3M9.5 12v1.5M14.5 12v1.5"/>',
  web: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.5 2.5 2.5 13.5 0 16M12 4c-2.5 2.5-2.5 13.5 0 16"/>',
  gitlab: '<path d="m12 20-8-6 2.5-9 2.5 6h6l2.5-6 2.5 9z"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  user: '<circle cx="12" cy="9" r="3.5"/><path d="M5 19.5c1.2-3.3 3.8-5 7-5s5.8 1.7 7 5"/>',
  theme: '<circle cx="12" cy="12" r="7.5"/><path d="M12 4.5v15a7.5 7.5 0 0 0 0-15z" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.01"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
};

const sprite = `<svg class="sprite" aria-hidden="true">${Object.entries(SYMBOLS)
  .map(([id, body]) => `<symbol id="i-${id}" viewBox="0 0 24 24">${body}</symbol>`)
  .join("")}</svg>`;

function icon(name: keyof typeof SYMBOLS & string): string {
  return `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

const TOOL_ICONS: Record<string, string> = {
  Bash: "term",
  Edit: "pen",
  Write: "pen",
  MultiEdit: "pen",
  Read: "doc",
  Grep: "search",
  Glob: "search",
  GitLab: "gitlab",
  Web: "web",
  Chrome: "web",
  "Sous-agent": "agent",
  Fin: "check",
};

// ---------------------------------------------------------------------------
// Pièces communes
// ---------------------------------------------------------------------------

const ref = (t: { project: string; iid: number }) => `${t.project}#${t.iid}`;
const time = (iso: string, now: Date) => ago(iso, now);

function extLink(href: string, text: string): string {
  return `<a class="ext" href="${esc(href)}" target="_blank" rel="noreferrer">${esc(text)}${icon("ext")}</a>`;
}

function actionButton(t: { key: string; project: string; iid: number }, a: UiAction, small = false, variant = ""): string {
  const phases = a.phases ? JSON.stringify(a.phases.map((p) => [p, RETRY_PHASE_LABELS[p]])) : "";
  const attrs = [
    `data-act="${esc(a.id)}"`,
    `data-key="${esc(t.key)}"`,
    `data-ticket="${esc(ref(t))}"`,
    `data-label="${esc(a.label)}"`,
    `data-effect="${esc(a.effect)}"`,
    `data-tone="${a.tone}"`,
    a.command ? `data-command="${esc(a.command)}"` : "",
    a.text ? `data-text="${a.text}"` : "",
    phases ? `data-phases="${esc(phases)}"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const cls = variant || `btn btn-${a.tone}${small ? " btn-sm" : ""}`;
  return `<button type="button" class="${cls}" ${attrs}>${esc(a.label)}</button>`;
}

function actionBar(t: { key: string; project: string; iid: number }, list: UiAction[], small = false, extra = ""): string {
  if (list.length === 0) return "";
  return `<div class="btns">${list.map((a) => actionButton(t, a, small)).join("")}${extra}</div>`;
}

function pending(list: PendingView[], now: Date): string {
  if (list.length === 0) return "";
  return `<ul class="pending">${list
    .map(
      (p) =>
        `<li class="${p.read ? "is-read" : "is-sent"}">${icon(p.read ? "done" : "progress")}<span><b>${esc(p.label)}</b> · ${
          p.read ? "lu par watch" : "posté sur GitLab, en attente de watch"
        } · ${time(p.at, now)}</span></li>`,
    )
    .join("")}</ul>`;
}

const STAGE_ICONS: Record<StageView["state"], string> = {
  done: "check",
  current: "progress",
  blocked: "blocked",
  paused: "pause",
  todo: "todo",
};
const STAGE_WORDS: Record<StageView["state"], string> = {
  done: "fait",
  current: "en cours",
  blocked: "bloqué",
  paused: "en pause",
  todo: "à venir",
};

function steps(list: StageView[]): string {
  return `<ol class="steps">${list
    .map((s) => {
      const label = STAGE_LABELS[s.label] ?? s.label;
      const time = s.durationMs > 0 ? `<b>${esc(duration(s.durationMs))}</b>` : `<b class="soft">${STAGE_WORDS[s.state]}</b>`;
      return `<li class="is-${s.state}"><span class="st">${icon(STAGE_ICONS[s.state] ?? "todo")}${esc(label)}<span class="sr"> : ${STAGE_WORDS[s.state]}</span></span><p>${time}${s.note ? `<span>${esc(s.note)}</span>` : ""}</p></li>`;
    })
    .join("")}</ol>`;
}

function sessionAction(a: SessionAction, now: Date): string {
  return `<li data-k="${esc(`${a.at ?? ""}|${a.tool}|${a.detail}`)}"><span class="ti">${icon(TOOL_ICONS[a.tool] ?? "agent")}</span><b>${esc(a.tool)}</b><code>${esc(a.detail)}</code>${
    a.at ? `<time datetime="${esc(a.at)}" data-ago>${esc(clock(a.at, now))}</time>` : ""
  }</li>`;
}

function sessionBlock(s: SessionInfo | undefined, now: Date): string {
  if (!s)
    return `<h4>Session</h4><p class="muted">Aucune session Claude en ce moment : SprintSaver lance des commandes ou attend GitLab.</p>`;
  const label = SESSION_LABELS[s.phase] ?? s.phase;
  const since = s.startedAt ? ` · depuis <time datetime="${esc(s.startedAt)}" data-elapsed>${esc(clock(s.startedAt, now))}</time>` : "";
  return `<h4>Session en cours : ${esc(label)}${s.iteration > 1 ? ` n° ${s.iteration}` : ""}<span class="muted">${since}</span></h4>${
    s.actions.length > 0
      ? `<ol class="acts">${s.actions.map((a) => sessionAction(a, now)).join("")}</ol>`
      : `<p class="muted">La session démarre.</p>`
  }`;
}

function statusSentence(t: TicketView, snap: Snapshot): string {
  if (t.status === "running") {
    const phase = t.runningPhase;
    let text = t.rework ? "Retouche de la MR (retours de review)" : phase ? RUNNING_LABELS[phase] : "En cours";
    if (!t.rework && phase === "tests_green" && t.counters.testFix > 0)
      text += ` · itération ${t.counters.testFix} sur ${snap.limits.testFix}`;
    if (!t.rework && phase === "reviewed" && t.counters.review > 0) text += ` · tour ${t.counters.review + 1} sur ${snap.limits.review}`;
    if (!t.rework && phase === "ci_green" && t.counters.ci > 0) text += ` · relance ${t.counters.ci} sur ${snap.limits.ci}`;
    const live = t.session?.startedAt
      ? `<span class="muted"> · session lancée ${time(t.session.startedAt, new Date(snap.generatedAt))}</span>`
      : "";
    return `<p class="say is-running">${icon("loop")}<span>${esc(text)}${live}</span></p>`;
  }
  const why = t.resumeRequested ?? (snap.watch.running ? "un autre ticket passe d'abord" : "watch est arrêté");
  return `<p class="say is-waiting">${icon("pause")}<span>En attente de reprise<span class="muted"> · ${esc(why)}</span></span></p>`;
}

function typePill(t: TicketView): string {
  return t.type ? `<span class="pill pill-type">${esc(t.type)}</span>` : "";
}

function ticketLinks(t: TicketView, detail = true): string {
  return `<p class="links">${extLink(t.webUrl, "Ticket GitLab")}${t.mrUrl ? extLink(t.mrUrl, `MR !${t.mrIid ?? ""}`) : ""}${
    detail ? `<a href="/t/${esc(t.key)}">Historique des sessions</a>` : ""
  }</p>`;
}

function stats(t: TicketView): string {
  const usd = cost(t.costUsd);
  return `<div class="stats"><p><b>${esc(duration(t.activeMs))}</b>de temps actif</p>${usd ? `<p><b>${esc(usd)}</b>coût des sessions</p>` : ""}${
    t.criteria.total > 0 ? `<p><b>${t.criteria.testable}/${t.criteria.total}</b>critères testables</p>` : ""
  }</div>`;
}

const ACTION_HINT = `<p class="hint">Chaque bouton poste une commande <code>/saver</code> en commentaire du ticket ; watch la lit en 30 s environ.</p>`;

// ---------------------------------------------------------------------------
// Cartes
// ---------------------------------------------------------------------------

function activeCard(t: TicketView, snap: Snapshot, now: Date, withActions = true, tag: "h1" | "h3" = "h3"): string {
  const options = t.options.length > 0 ? `<span class="pill">${esc(t.options.join(" · "))}</span>` : "";
  return `<article class="card now${t.status === "running" ? " is-live" : ""}" id="t-${esc(t.key)}">
<div class="top">
<p class="row"><a class="ref" href="/t/${esc(t.key)}">${esc(ref(t))}</a>${typePill(t)}${options}<span class="branch">${icon("branch")}<code>${esc(t.branch)}</code></span></p>
<${tag} class="card-title">${esc(t.title)}</${tag}>
${statusSentence(t, snap)}
${steps(t.stages)}
</div>
<div class="mid"><div class="session">${sessionBlock(t.session, now)}</div>${stats(t)}</div>
<div class="foot">${ticketLinks(t)}${withActions ? actionBar(t, t.actions) : ""}${withActions && t.actions.length > 0 ? ACTION_HINT : ""}${pending(t.pending, now)}</div>
</article>`;
}

function blockedWhere(t: TicketView): string {
  const stage = t.stages.find((s) => s.state === "blocked");
  return stage ? (BLOCKED_AT[stage.label] ?? "") : "";
}

function attentionPill(t: TicketView): string {
  if (t.status === "blocked") {
    if (t.questions.length > 0) return `<span class="pill pill-blocked">${icon("blocked")}Bloqué · question à l'auteur</span>`;
    return `<span class="pill pill-blocked">${icon("blocked")}Bloqué ${esc(blockedWhere(t))}</span>`;
  }
  if (t.status === "plan") return `<span class="pill pill-plan">${icon("plan")}Plan à valider</span>`;
  return `<span class="pill pill-paused">${icon("pause")}En pause</span>`;
}

function attentionCard(t: TicketView, now: Date, withSteps = false, tag: "h1" | "h3" = "h3"): string {
  const reason = t.blockedReason
    ? `<p class="reason">${inline(t.blockedReason.charAt(0).toUpperCase() + t.blockedReason.slice(1))}.</p>`
    : t.status === "plan"
      ? `<p class="reason">Plan publié en commentaire du ticket ${time(t.updatedAt, now)} : il attend ta validation pour passer aux tests et au développement.</p>`
      : `<p class="reason">Mis en pause ${time(t.updatedAt, now)}.</p>`;
  const detail = t.blockedDetail ? `<p class="detail">${inline(t.blockedDetail)}</p>` : "";
  const questions = t.questions.length > 0 ? `<ol class="questions">${t.questions.map((q) => `<li>${inline(q)}</li>`).join("")}</ol>` : "";
  const mr = t.mrUrl ? `<p class="meta">${icon("mr")}${extLink(t.mrUrl, `MR !${t.mrIid ?? ""}`)}<span>en draft</span></p>` : "";
  return `<article class="card attn" id="t-${esc(t.key)}">
<p class="row">${attentionPill(t)}<a class="ref" href="/t/${esc(t.key)}">${esc(ref(t))}</a></p>
<${tag} class="card-title"><a href="${esc(t.webUrl)}" target="_blank" rel="noreferrer">${esc(t.title)}</a></${tag}>
${reason}${detail}${questions}${mr}
${withSteps ? steps(t.stages) : ""}${actionBar(t, t.actions, false, t.status === "plan" ? `<a class="read-plan" href="/t/${esc(t.key)}#plan">Lire le plan</a>` : "")}${pending(t.pending, now)}
</article>`;
}

/** Ligne d'information : chaque élément reste d'un seul tenant (« il y a 2 h 01 »), le retour se fait entre eux. */
function metaLine(parts: string[]): string {
  return parts.map((p) => `<span class="m">${p}</span>`).join(" · ");
}

function backlogRow(q: QueueItemView, i: number, now: Date): string {
  const next = q.actions.find((a) => a.id === "next");
  const plan = q.actions.find((a) => a.id === "plan");
  const meta = metaLine([esc(ref(q)), `étiqueté ${time(q.labeledAt, now)}`, ...q.options.map(esc)]);
  const right = [
    q.priority ? `<span class="pill">${icon("up")}prioritaire</span>` : next ? actionButton(q, next, true) : "",
    plan ? actionButton(q, plan, false, "btn-link") : "",
  ].join("");
  return `<li id="q-${esc(q.key)}"><span class="rk">${i + 1}</span><span class="cell"><span class="sub">${meta}</span><a class="tt" href="${esc(q.webUrl)}" target="_blank" rel="noreferrer">${esc(q.title)}</a>${pending(q.pending, now)}</span>${right ? `<span class="end">${right}</span>` : ""}</li>`;
}

function deliveredRow(t: TicketView, now: Date): string {
  const proven =
    t.criteria.testable > 0
      ? `${icon("check")}<span><b>${t.criteria.proven}/${t.criteria.testable}</b> prouvés${t.criteria.total > t.criteria.testable ? `<span class="muted"> · ${t.criteria.total - t.criteria.testable} non testable${t.criteria.total - t.criteria.testable > 1 ? "s" : ""}</span>` : ""}</span>`
      : `<span class="muted">aucun critère testable</span>`;
  return `<li id="d-${esc(t.key)}">${icon("done")}<span class="cell"><span class="sub">${metaLine([esc(ref(t)), `livré ${time(t.updatedAt, now)}`])}</span><a class="tt" href="/t/${esc(t.key)}">${esc(t.title)}</a></span><span class="r c-mr">${t.mrUrl ? extLink(t.mrUrl, `!${t.mrIid ?? ""}`) : ""}</span><span class="r num c-time" title="Temps actif">${esc(duration(t.activeMs))}</span><span class="r num c-cost" title="Coût des sessions">${esc(cost(t.costUsd) || "–")}</span><span class="pr">${proven}</span></li>`;
}

function section(id: string, title: string, count: number | null, body: string, sub = ""): string {
  return `<section id="${id}" aria-labelledby="${id}-h"><h2 id="${id}-h">${esc(title)}${count !== null && count > 0 ? `<span class="n">${count}</span>` : ""}</h2>${
    sub ? `<p class="section-sub">${sub}</p>` : ""
  }${body}</section>`;
}

function empty(iconName: string, text: string): string {
  return `<div class="card empty">${icon(iconName)}<p>${text}</p></div>`;
}

function notices(snap: Snapshot): string {
  const out: string[] = [];
  if (!snap.watch.running) {
    out.push(
      `<p class="notice">${icon("off")}<span><b>watch est arrêté.</b> Aucun ticket n'avance et les commandes postées attendent son démarrage : lance <code>sprintsaver watch</code> dans un terminal.</span></p>`,
    );
  }
  if (!snap.actions.enabled)
    out.push(`<p class="notice">${icon("info")}<span><b>Actions désactivées.</b> ${esc(snap.actions.reason)}</span></p>`);
  return out.join("");
}

// ---------------------------------------------------------------------------
// Vue d'ensemble
// ---------------------------------------------------------------------------

export function renderMain(snap: Snapshot): string {
  const now = new Date(snap.generatedAt);
  const label = `<code>${esc(snap.triggerLabel)}</code>`;
  const waiting = snap.attention.length;
  const title = `${waiting > 0 ? `(${waiting}) ` : ""}SprintSaver · suivi`;

  const active =
    snap.active.length > 0
      ? snap.active.map((t) => activeCard(t, snap, now)).join("")
      : empty(
          snap.watch.running ? "todo" : "off",
          snap.watch.running
            ? `Aucun ticket en cours. watch prendra le prochain ticket du backlog à son prochain passage.`
            : `Aucun ticket en cours.`,
        );

  const attention =
    snap.attention.length > 0 ? snap.attention.map((t) => attentionCard(t, now)).join("") : empty("done", "Rien à débloquer.");

  let backlog: string;
  if (snap.queue.status === "loading") backlog = `<div class="card empty">${icon("progress")}<p>Lecture du backlog sur GitLab…</p></div>`;
  else {
    const error =
      snap.queue.status === "error"
        ? `<p class="notice">${icon("info")}<span>Backlog illisible sur GitLab : ${esc(snap.queue.message)}${snap.queue.items.length > 0 ? ". Dernière version connue :" : "."}</span></p>`
        : "";
    backlog =
      error +
      (snap.queue.items.length > 0
        ? `<ol class="card list backlog">${snap.queue.items.map((q, i) => backlogRow(q, i, now)).join("")}</ol>`
        : snap.queue.status === "ok"
          ? empty("folder", `Backlog vide. Pose ${label} sur un ticket qui a des critères d'acceptation pour le confier à SprintSaver.`)
          : "");
  }
  const backlogSub =
    snap.queue.status === "ok"
      ? `Tickets ${label}, dans l'ordre de prise en charge · lu ${time(snap.queue.fetchedAt, now)}`
      : `Tickets ${label}, dans l'ordre de prise en charge`;

  const delivered =
    snap.delivered.length > 0
      ? `<ol class="card list done">${snap.delivered.map((t) => deliveredRow(t, now)).join("")}</ol>`
      : empty("mr", "Aucune MR livrée pour l'instant.");

  const queueCount = snap.queue.status === "loading" ? null : snap.queue.items.length;
  return `<span hidden data-page-title="${esc(title)}"></span><h1 class="sr">Suivi de SprintSaver</h1>${notices(snap)}
<div class="grid">
<div class="col">${section("now", "En cours", snap.active.length > 1 ? snap.active.length : null, active)}${section(
    "delivered",
    "Livrés",
    null,
    delivered,
    "MR prêtes à relire, assignées à toi",
  )}</div>
<div class="col side">${section("attention", "Action requise", waiting, attention)}${section("backlog", "Backlog", queueCount, backlog, backlogSub)}</div>
</div>`;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function watchPill(snap: Snapshot, now: Date): string {
  if (!snap.watch.running) return `<p class="watch is-off">${icon("off")}<span><b>watch arrêté</b></span></p>`;
  const what = snap.watch.command && snap.watch.command !== "watch" ? esc(snap.watch.command) : "watch actif";
  return `<p class="watch is-on">${icon("live")}<span><b>${what}</b>${snap.watch.since ? ` depuis ${esc(clock(snap.watch.since, now))}` : ""}</span></p>`;
}

function shell(snap: Snapshot, opts: PageOptions, title: string, main: string, live: boolean): string {
  const now = new Date(snap.generatedAt);
  const user = snap.actions.enabled ? `<p class="who">${icon("user")}<span>${esc(snap.actions.username)}</span></p>` : "";
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="sprintsaver-token" content="${esc(opts.token)}">
<title>${esc(title)}</title>
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<link rel="preload" href="/assets/fonts/figtree-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/styles.css">
<script src="/assets/app.js" defer></script>
</head>
<body>
${sprite}
<header class="bar">
<a class="brand" href="/"><img src="/assets/icon.svg" alt="" width="34" height="34"><span>SprintSaver</span></a>
${watchPill(snap, now)}
<div class="bar-end"><p class="projects">${icon("folder")}<span>${esc(plural(snap.projects.length, "projet"))}</span></p>${user}<button type="button" id="theme" class="icon-btn" aria-label="Basculer entre thème clair et sombre" title="Thème clair ou sombre">${icon("theme")}</button></div>
</header>
<p id="conn" class="conn" role="status" hidden>Serveur injoignable : la page n'est plus à jour. Relance <code>sprintsaver ui</code>.</p>
<main id="app"${live ? ' data-live="1"' : ""}>${main}</main>
<dialog id="act-dialog" aria-labelledby="act-title">
<form method="dialog">
<h2 id="act-title"><span data-f="title"></span><span class="dialog-ref" data-f="ticket"></span></h2>
<p class="dialog-effect" data-f="effect"></p>
<div class="dialog-command" data-f="command-row"><p>Commentaire posté sur le ticket avec ton compte GitLab :</p><pre data-f="command"></pre></div>
<p class="field" data-f="phase-row" hidden><label for="act-phase">Relancer depuis</label><select id="act-phase" data-f="phase"></select></p>
<p class="field" data-f="text-row" hidden><label for="act-text" data-f="text-label"></label><textarea id="act-text" data-f="text" rows="4" maxlength="4000"></textarea></p>
<p class="dialog-error" data-f="error" role="alert" hidden></p>
<p class="dialog-actions"><button type="button" class="btn btn-default" data-f="cancel">Annuler</button><button type="submit" class="btn btn-primary" data-f="submit">Poster</button></p>
</form>
</dialog>
<p id="toast" class="toast" role="status" hidden></p>
</body>
</html>
`;
}

export function renderPage(snap: Snapshot, opts: PageOptions): string {
  const waiting = snap.attention.length;
  return shell(snap, opts, `${waiting > 0 ? `(${waiting}) ` : ""}SprintSaver · suivi`, renderMain(snap), true);
}

// ---------------------------------------------------------------------------
// Page d'un ticket
// ---------------------------------------------------------------------------

function deliveredCard(t: TicketView, now: Date, tag: "h1" | "h3" = "h3"): string {
  return `<article class="card now" id="t-${esc(t.key)}">
<div class="top">
<p class="row"><span class="ref">${esc(ref(t))}</span>${typePill(t)}<span class="branch">${icon("branch")}<code>${esc(t.branch)}</code></span></p>
<${tag} class="card-title">${esc(t.title)}</${tag}>
<p class="say is-done">${icon("done")}<span>Livré ${time(t.updatedAt, now)} · MR prête à relire</span></p>
${steps(t.stages)}
</div>
<div class="foot">${ticketLinks(t, false)}${actionBar(t, t.actions)}${t.actions.length > 0 ? ACTION_HINT : ""}${pending(t.pending, now)}</div>
</article>`;
}

export function renderTicketPage(snap: Snapshot, d: TicketDetailInput, opts: PageOptions): string {
  const now = new Date(snap.generatedAt);
  const { state } = d;
  const view = [...snap.active, ...snap.attention, ...snap.delivered].find((t) => t.key === state.key);
  const criteria = state.analysis?.criteria ?? [];
  const proofs = new Map(state.proofs.map((p) => [p.index, p]));

  let head: string;
  if (!view) {
    head = `<article class="card attn"><p class="row"><span class="ref">${esc(`${state.projectName}#${state.iid}`)}</span></p><h1 class="card-title">${esc(state.title)}</h1><p class="links">${extLink(state.webUrl, "Ticket GitLab")}${
      state.mrUrl ? extLink(state.mrUrl, `MR !${state.mrIid ?? ""}`) : ""
    }</p></article>`;
  } else if (view.status === "running" || view.status === "waiting") head = activeCard(view, snap, now, true, "h1");
  else if (view.status === "delivered") head = deliveredCard(view, now, "h1");
  else head = attentionCard(view, now, true, "h1");

  const sessions =
    d.summaries.length > 0
      ? `<div class="card table-wrap"><table><thead><tr><th scope="col">Session</th><th scope="col">Début</th><th scope="col" class="num">Durée</th><th scope="col" class="num">Tours</th><th scope="col" class="num">Coût</th><th scope="col">Résultat</th><th scope="col">Faits</th></tr></thead><tbody>${d.summaries
          .map(
            (s) =>
              `<tr class="is-${s.outcome}"><td><b>${esc(SESSION_LABELS[s.phase] ?? s.phase)}</b>${s.iteration > 1 ? ` n° ${s.iteration}` : ""}</td><td>${esc(clock(s.startedAt, now))}</td><td class="num">${esc(duration(s.durationMs))}</td><td class="num">${s.numTurns ?? ""}</td><td class="num">${esc(cost(s.costUsd ?? 0))}</td><td><span class="outcome">${esc(OUTCOME_LABELS[s.outcome])}</span></td><td class="facts">${inline(s.facts.slice(0, 3).join(" · "))}</td></tr>`,
          )
          .join("")}</tbody></table></div>`
      : empty("todo", "Aucune session enregistrée pour ce passage.");

  const crit =
    criteria.length > 0
      ? `<ol class="card list criteria">${criteria
          .map((c) => {
            const p = proofs.get(c.index);
            const [cls, word, ic] = p?.proven
              ? ["is-proven", "prouvé", "done"]
              : c.testable
                ? ["is-testable", "testable", "todo"]
                : ["is-manual", "non testable", "info"];
            const detail = !c.testable && c.reason ? c.reason : p?.tests.length ? p.tests.join(", ") : "";
            // Case venue d'un commentaire (ADR, amendement 10) : son auteur, car elle n'est pas cochée à la livraison.
            const extra = [c.noteAuthor ? `commentaire de @${c.noteAuthor}` : "", detail].filter(Boolean).join(" · ");
            return `<li class="${cls}">${icon(ic)}<span class="cell"><span class="tt">${inline(c.text)}</span>${extra ? `<span class="sub">${inline(extra)}</span>` : ""}</span><span class="pill">${word}</span></li>`;
          })
          .join("")}</ol>`
      : empty("todo", "Aucun critère d'acceptation relevé.");

  const tests =
    state.tests.length > 0
      ? `<ol class="card list tests">${state.tests
          .map(
            (t) =>
              `<li>${icon(t.change === "added" ? "pen" : "doc")}<span class="cell"><span class="tt">${esc(t.name)}</span><span class="sub"><code>${esc(t.file)}</code> · ${t.change === "added" ? "ajouté" : "modifié"}${
                t.criteria.length > 0 ? ` · critère${t.criteria.length > 1 ? "s" : ""} ${t.criteria.map((i) => i + 1).join(", ")}` : ""
              }</span></span></li>`,
          )
          .join("")}</ol>`
      : "";

  const plan =
    state.analysis && state.analysis.plan.length > 0
      ? `<div class="card prose"><ol>${state.analysis.plan.map((p) => `<li>${esc(p)}</li>`).join("")}</ol>${
          state.analysis.assumptions.length > 0
            ? `<h4>Hypothèses</h4><ul>${state.analysis.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>`
            : ""
        }</div>`
      : "";

  const main = `<p class="back"><a href="/">${icon("back")}Vue d'ensemble</a></p>
${head}
<div class="grid ticket-grid">
<div class="col">${section("sessions", "Sessions", d.summaries.length, sessions, "Une ligne par session Claude ou commande du moteur, dans l'ordre")}${
    plan ? section("plan", "Plan", null, plan) : ""
  }${d.retro ? section("retro", "Rétro", null, `<div class="card prose"><pre>${esc(d.retro)}</pre></div>`) : ""}</div>
<div class="col side">${section("criteria", "Critères d'acceptation", criteria.length, crit)}${tests ? section("tests", "Tests écrits", state.tests.length, tests) : ""}</div>
</div>`;
  return shell(snap, opts, `${state.projectName}#${state.iid} · SprintSaver`, main, false);
}
