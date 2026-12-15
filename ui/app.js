// @ts-check
// Interface de suivi SprintSaver : rafraîchit le contenu sans recharger la page, tient les temps relatifs à jour
// et poste les actions (commandes /saver en commentaire du ticket) après confirmation.

const REFRESH_MS = 3000;
const main = /** @type {HTMLElement} */ (document.getElementById("app"));
const token = document.querySelector('meta[name="sprintsaver-token"]')?.getAttribute("content") ?? "";
const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById("act-dialog"));
const toast = document.getElementById("toast");
const conn = document.getElementById("conn");
/** Le contenu se rafraîchit seulement sur la vue d'ensemble. */
const live = main?.dataset.live === "1";

let etag = "";
let busy = false;

// ---------------------------------------------------------------------------
// Temps relatifs (le serveur rend des heures fixes : la page ne change que si l'état change)
// ---------------------------------------------------------------------------

/** @param {number} s */
function span(s) {
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return m < 10 && s % 60 ? `${m} min ${String(s % 60).padStart(2, "0")}` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${String(m % 60).padStart(2, "0")}` : `${h} h`;
}

function tick() {
  const now = Date.now();
  for (const el of document.querySelectorAll("time[data-ago]")) {
    const t = Date.parse(el.getAttribute("datetime") ?? "");
    if (Number.isNaN(t)) continue;
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (!el.getAttribute("title")) el.setAttribute("title", new Date(t).toLocaleString("fr-FR"));
    el.textContent =
      s < 10
        ? "à l'instant"
        : s < 86400 * 2
          ? `il y a ${span(s)}`
          : new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  }
  for (const el of document.querySelectorAll("time[data-elapsed]")) {
    const t = Date.parse(el.getAttribute("datetime") ?? "");
    if (!Number.isNaN(t)) el.textContent = span(Math.max(0, Math.round((now - t) / 1000)));
  }
}

// ---------------------------------------------------------------------------
// Rafraîchissement : garde le focus, ne coupe pas une sélection, fait glisser les nouvelles actions de session
// ---------------------------------------------------------------------------

/** Sélecteur qui retrouve l'élément ayant le focus dans la nouvelle version du contenu. */
function focusSelector() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !main.contains(el)) return null;
  if (el.dataset.act && el.dataset.key) return `[data-act="${CSS.escape(el.dataset.act)}"][data-key="${CSS.escape(el.dataset.key)}"]`;
  const href = el.getAttribute("href");
  if (href) return `a[href="${CSS.escape(href)}"]`;
  return null;
}

function selectionInMain() {
  const sel = document.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.anchorNode && main.contains(sel.anchorNode));
}

async function refresh() {
  if (!live || busy || document.hidden || dialog?.open || selectionInMain()) return;
  try {
    const res = await fetch("/?main", { headers: etag ? { "If-None-Match": etag } : {} });
    conn?.toggleAttribute("hidden", true);
    if (res.status === 304 || !res.ok) return;
    etag = res.headers.get("ETag") ?? "";
    const html = await res.text();
    if (selectionInMain()) return;
    const focus = focusSelector();
    const seen = new Set([...main.querySelectorAll(".acts li[data-k]")].map((li) => li.getAttribute("data-k")));
    main.innerHTML = html;
    if (seen.size > 0) {
      for (const li of main.querySelectorAll(".acts li[data-k]")) if (!seen.has(li.getAttribute("data-k"))) li.classList.add("is-new");
    }
    if (focus) /** @type {HTMLElement | null} */ (main.querySelector(focus))?.focus({ preventScroll: true });
    const title = main.querySelector("[data-page-title]")?.getAttribute("data-page-title");
    if (title) document.title = title;
    tick();
  } catch {
    conn?.toggleAttribute("hidden", false);
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** @param {string} text */
function showToast(text) {
  if (!toast) return;
  toast.textContent = text;
  toast.toggleAttribute("hidden", false);
  clearTimeout(Number(toast.dataset.timer));
  toast.dataset.timer = String(setTimeout(() => toast.toggleAttribute("hidden", true), 6000));
}

/** @param {string} name */
const field = (name) => /** @type {HTMLElement} */ (dialog?.querySelector(`[data-f=${name}]`));

/** Mêmes règles que le serveur (src/ui/actions.ts) : lignes vides retirées, `>` et `/saver` échappés en début de ligne. */
function guidanceLines(/** @type {string} */ text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .map((l) => (/^\s*(>|\/saver)/i.test(l) ? `\\${l.trimStart()}` : l));
}

/** Aperçu exact du commentaire et libellé du bouton d'envoi, mis à jour à chaque saisie. */
function updatePreview() {
  if (!dialog) return;
  const form = /** @type {HTMLFormElement} */ (dialog.querySelector("form"));
  const d = form.dataset;
  const phase = /** @type {HTMLSelectElement} */ (field("phase"));
  const text = /** @type {HTMLTextAreaElement} */ (field("text"));
  const submit = /** @type {HTMLButtonElement} */ (field("submit"));
  const phaseLabel = phase.selectedOptions[0]?.value ? phase.selectedOptions[0].textContent : "";
  if (d.command) {
    const head = d.phases && phase.value ? `${d.command} ${phase.value}` : d.command;
    const lines = d.textMode === "optional" ? guidanceLines(text.value) : [];
    field("command").textContent = [head, ...lines].join("\n");
  } else {
    field("command").textContent = text.value.trim() || "(ta réponse, telle que tu l'écris)";
  }
  submit.textContent = d.phases ? (phaseLabel ? `${d.label?.replace(/…$/, "")} ${phaseLabel}` : "Choisis l'étape") : (d.label ?? "Poster");
  submit.disabled = Boolean(d.phases) && !phase.value;
}

/** @param {HTMLButtonElement} button */
function openAction(button) {
  if (!dialog) return;
  const d = button.dataset;
  const form = /** @type {HTMLFormElement} */ (dialog.querySelector("form"));
  form.reset();
  Object.assign(form.dataset, {
    key: d.key ?? "",
    action: d.act ?? "",
    ticket: d.ticket ?? "",
    label: d.label ?? "",
    command: d.command ?? "",
    phases: d.phases ?? "",
    textMode: d.text ?? "",
  });
  field("title").textContent = d.label ?? "";
  field("ticket").textContent = d.ticket ?? "";
  field("effect").textContent = d.effect ?? "";
  const error = field("error");
  error.textContent = "";
  error.toggleAttribute("hidden", true);

  const phase = /** @type {HTMLSelectElement} */ (field("phase"));
  const phases = d.phases ? /** @type {[string, string][]} */ (JSON.parse(d.phases)) : [];
  phase.replaceChildren(new Option("Choisir l'étape…", ""), ...phases.map(([value, label]) => new Option(label, value)));
  phase.required = phases.length > 0;
  field("phase-row").toggleAttribute("hidden", phases.length === 0);

  const text = /** @type {HTMLTextAreaElement} */ (field("text"));
  text.required = d.text === "required";
  field("text-label").textContent = d.text === "required" ? "Ta réponse aux questions" : "Consigne pour les sessions (facultative)";
  field("text-row").toggleAttribute("hidden", !d.text);

  const submit = /** @type {HTMLButtonElement} */ (field("submit"));
  submit.className = d.tone === "danger" ? "btn btn-danger-fill" : "btn btn-primary";
  updatePreview();
  dialog.showModal();
  (d.text === "required" ? text : phases.length > 0 ? phase : submit).focus();
}

/** @param {SubmitEvent} event */
async function submitAction(event) {
  event.preventDefault();
  if (!dialog) return;
  const form = /** @type {HTMLFormElement} */ (event.target);
  const submit = /** @type {HTMLButtonElement} */ (field("submit"));
  const error = field("error");
  const phase = /** @type {HTMLSelectElement} */ (field("phase"));
  const text = /** @type {HTMLTextAreaElement} */ (field("text"));
  submit.disabled = true;
  submit.setAttribute("aria-busy", "true");
  busy = true;
  try {
    const res = await fetch("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SprintSaver-Token": token },
      body: JSON.stringify({ key: form.dataset.key, action: form.dataset.action, phase: phase.value || undefined, text: text.value || undefined }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Erreur ${res.status}`);
    dialog.close();
    showToast(`${data.label} : posté sur ${form.dataset.ticket}. watch le lira dans 30 s environ.`);
  } catch (err) {
    error.textContent = err instanceof Error ? err.message : String(err);
    error.toggleAttribute("hidden", false);
  } finally {
    submit.disabled = false;
    submit.removeAttribute("aria-busy");
    busy = false;
    etag = "";
    void refresh();
  }
}

document.addEventListener("click", (event) => {
  const target = /** @type {HTMLElement} */ (event.target);
  const button = target.closest("button[data-act]");
  if (button) openAction(/** @type {HTMLButtonElement} */ (button));
  if (target.closest("[data-f=cancel]")) dialog?.close();
});
dialog?.querySelector("form")?.addEventListener("submit", (e) => void submitAction(/** @type {SubmitEvent} */ (e)));
dialog?.querySelector("form")?.addEventListener("input", updatePreview);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});

// Thème : suit le système, sauf choix explicite mémorisé.
const themeButton = document.getElementById("theme");
function applyTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem("sprintsaver-theme");
  } catch {}
  if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
  else delete document.documentElement.dataset.theme;
}
themeButton?.addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
  try {
    localStorage.setItem("sprintsaver-theme", dark ? "light" : "dark");
  } catch {}
  applyTheme();
});
applyTheme();

tick();
setInterval(tick, 1000);
setInterval(() => void refresh(), REFRESH_MS);
