/**
 * Commandes `/saver` lues dans les commentaires des tickets et des MR (ADR, amendement 8).
 *
 * Le service lit les commentaires nouveaux des tickets suivis (états, tickets en file), exécute les commandes
 * des personnes autorisées, réagit au commentaire (✅ ou ❌) et répond si besoin. Il n'écrit jamais l'état d'un
 * ticket en cours de traitement : les commandes d'un ticket qui tourne se limitent à `stop`, `abort`, `status`
 * et `help`. Les autres posent une demande de reprise (`resumeRequest`) ou une option dans l'état d'un ticket
 * à l'arrêt, que le moteur consomme à son prochain passage.
 */
import type { CommandRecord, CommandStore, GitLabApi, GitOps, NoteTarget, ResumeRequest, StateStore, TicketState } from "../contracts.js";
import { TICKET_PHASES, type Note } from "../contracts.js";
import type { Config, ProjectConfig } from "../config/schema.js";
import { ticketKey } from "../config/paths.js";
import { effortProfile } from "../config/effort.js";
import { SIGNATURE, commandReply } from "../domain/comments.js";
import { helpText, optionOf, parseCommands, type Command, type TicketOptions } from "../domain/commands.js";
import { statusNoteBody } from "../domain/status-note.js";
import { forgeTerms } from "../domain/forge-terms.js";
import { log } from "../log.js";
import { isInProgress, queuedIssues } from "./queue.js";
import { canSkipReview, inCiStage, phaseIndex, reachedPhase, retryTarget } from "./resume.js";
import { errorMessage } from "./util.js";

/** Livré depuis moins de ce délai, un ticket reste à l'écoute des commandes sur sa MR (`fix`). */
export const DELIVERED_LISTEN_MS = 14 * 24 * 3_600_000;

/** Interruption d'un traitement en cours (fournie par la boucle `watch`). */
export interface RunControl {
  /** Arrêt après la phase en cours. */
  stop(): void;
  /** Arrêt immédiat : la session agent en cours est interrompue. */
  abort(): void;
}

export interface CommandDeps {
  config: Config;
  gitlab: GitLabApi;
  git: GitOps;
  store: StateStore;
  commandStore: CommandStore;
  now?: () => Date;
}

export interface CommandService {
  /** Lit et exécute les nouvelles commandes de tous les tickets suivis ; renvoie le nombre de commandes lues (relances sur réponse comprises). */
  poll(): Promise<number>;
  /** Déclare le ticket en cours de traitement ; renvoie la fonction qui le retire. */
  registerRun(key: string, control: RunControl): () => void;
  /** Fin d'un traitement : pause demandée par `stop` / `abort`, priorité (`next`) consommée. */
  afterProcess(key: string): Promise<void>;
}

interface Target {
  project: ProjectConfig;
  iid: number;
  key: string;
}

interface Outcome {
  ok: boolean;
  reply?: string;
}

const LIVE_COMMANDS: ReadonlySet<Command["name"]> = new Set(["help", "status", "stop", "abort"]);

const ok = (reply?: string): Outcome => ({ ok: true, ...(reply ? { reply } : {}) });
const fail = (reply: string): Outcome => ({ ok: false, reply });

export function createCommandService(deps: CommandDeps): CommandService {
  const { config, gitlab, git, store, commandStore } = deps;
  const now = deps.now ?? (() => new Date());
  const runs = new Map<string, RunControl>();
  /** Tickets dont l'arrêt a été demandé pendant leur traitement : mis en pause à la fin. */
  const stopRequested = new Set<string>();
  let chain: Promise<unknown> = Promise.resolve();

  const allowed = new Set([config.forge.username, ...config.commands.allowedUsers].map((u) => u.toLowerCase()));
  const terms = forgeTerms(config.forge.kind);
  const isAllowed = (username: string) => allowed.has(username.toLowerCase());

  async function updateRecord(key: string, fn: (record: CommandRecord) => void): Promise<void> {
    const record = await commandStore.load(key);
    fn(record);
    await commandStore.save(key, record);
  }

  async function saveState(state: TicketState): Promise<void> {
    await store.save({ ...state, updatedAt: now().toISOString() });
  }

  // -------------------------------------------------------------------------
  // Exécution des commandes
  // -------------------------------------------------------------------------

  interface Ctx {
    target: Target;
    /** État relu avant la commande ; null si le ticket n'a pas encore été pris en charge. */
    state: TicketState | null;
    running: boolean;
  }

  async function setRequest(ctx: Ctx, request: ResumeRequest): Promise<Outcome> {
    if (!ctx.state) return fail("Ce ticket n'a pas encore été pris en charge.");
    await saveState({ ...ctx.state, resumeRequest: request });
    return ok();
  }

  async function execute(command: Command, ctx: Ctx): Promise<Outcome> {
    const { state, running, target } = ctx;
    if (running && !LIVE_COMMANDS.has(command.name)) {
      const phase = state ? ` (phase « ${reachedPhase(state)} »)` : "";
      return fail(`Ticket en cours de traitement${phase} : renvoyez la commande quand il sera bloqué, en pause ou livré.`);
    }
    switch (command.name) {
      case "help":
        return ok(helpText(terms));
      case "status":
        return ok(statusReply(ctx));
      case "stop":
      case "abort": {
        const control = runs.get(target.key);
        if (control) {
          stopRequested.add(target.key);
          if (command.name === "abort") control.abort();
          else control.stop();
          return ok(
            command.name === "abort"
              ? "Arrêt immédiat demandé : la session en cours est interrompue, le ticket passe en pause (`/saver go` pour reprendre)."
              : "Arrêt demandé : le ticket passe en pause à la fin de la phase en cours (`/saver go` pour reprendre).",
          );
        }
        if (state && isInProgress(state) && !state.pause) {
          await saveState({ ...state, pause: { reason: "stop" } });
          return ok("Ticket en pause. `/saver go` pour reprendre.");
        }
        return fail(state ? `Rien à arrêter : le ticket est « ${state.phase} ».` : "Rien à arrêter : ticket pas encore pris en charge.");
      }
      case "go": {
        if (!state?.pause) return fail("Rien en attente : le ticket n'est pas en pause.");
        const { pause, options, guidance, ...rest } = state;
        const nextOptions = pause.reason === "plan" && options ? { ...options, plan: false } : options;
        const nextGuidance = command.guidance ? [...(guidance ?? []), command.guidance].slice(-5) : guidance;
        await saveState({ ...rest, ...(nextOptions ? { options: nextOptions } : {}), ...(nextGuidance ? { guidance: nextGuidance } : {}) });
        return ok();
      }
      case "retry": {
        if (!state) return fail("Ce ticket n'a pas encore été pris en charge : mettez le label pour le lancer.");
        if (state.phase === "finalized") {
          return fail(
            `Ticket livré : \`/saver fix\` retouche la ${terms.mr} (fils non résolus et consigne), \`/saver restart confirm\` repart de zéro.`,
          );
        }
        if (command.from) {
          if (state.rework) return fail(`Une retouche de la ${terms.mr} est en cours : \`/saver retry\` seul la reprend.`);
          const t = retryTarget(command.from, state);
          if (!t.ok) return fail(`Impossible de repartir de « ${command.from} » : ${t.reason}.`);
        }
        return setRequest(ctx, { kind: "retry", from: command.from, guidance: command.guidance });
      }
      case "skip": {
        if (!state) return fail("Ce ticket n'a pas encore été pris en charge.");
        if (command.what === "ci") {
          return inCiStage(state)
            ? setRequest(ctx, { kind: "skip-ci" })
            : fail("`skip ci` ne s'applique qu'à un ticket arrêté ou bloqué pendant la CI.");
        }
        return canSkipReview(state)
          ? setRequest(ctx, { kind: "skip-review" })
          : fail("`skip review` ne s'applique qu'entre les tests verts et la livraison.");
      }
      case "fix": {
        if (state?.phase !== "finalized" || state.mrIid === undefined) {
          return fail(
            state?.rework
              ? "Une retouche est déjà en cours : `/saver retry` la reprend."
              : `\`fix\` s'applique à un ticket livré, avec sa ${terms.mr}.`,
          );
        }
        const threads = await gitlab.listOpenMrThreads(target.project.id, state.mrIid);
        if (threads.length === 0 && !command.guidance) {
          return fail(`Rien à corriger : aucun fil non résolu sur la ${terms.mr}. Ajoutez une consigne : \`/saver fix <consigne>\`.`);
        }
        return setRequest(ctx, { kind: "fix", guidance: command.guidance });
      }
      case "next": {
        if (state && (!isInProgress(state) || state.pause)) {
          return fail("Ce ticket n'est pas dans la file : `/saver retry` ou `/saver go` le reprend.");
        }
        await updateRecord(target.key, (r) => {
          r.priority = now().getTime();
        });
        return ok("Ce ticket passe en tête de file.");
      }
      case "restart": {
        if (!state) return fail("Rien à réinitialiser : ticket pas encore pris en charge.");
        if (!command.confirmed) {
          return fail(
            `Cette commande supprime la branche \`${state.branch}\` et l'état du ticket, puis le relance de zéro. Confirmez avec \`/saver restart confirm\`.`,
          );
        }
        await restart(target, state);
        return ok("Repart de zéro : branche et état supprimés, ticket remis en file.");
      }
      default: {
        const options = optionOf(command);
        if (options) return setOptions(ctx, options, command.name);
        return fail("Commande non gérée.");
      }
    }
  }

  async function setOptions(ctx: Ctx, options: TicketOptions, name: string): Promise<Outcome> {
    const { state, target } = ctx;
    const label = describeOptions(options);
    if (!state) {
      await updateRecord(target.key, (r) => {
        r.pending = { ...r.pending, ...options };
      });
      return ok(`${label} : enregistré, appliqué à la prise en charge.`);
    }
    if (state.phase === "finalized") return fail("Ticket livré : les options ne s'appliquent plus.");
    await saveState({ ...state, options: { ...state.options, ...options } });
    const late = name === "plan" && phaseIndex(reachedPhase(state)) >= phaseIndex("analysed");
    return ok(
      `${label} : enregistré${late ? " (l'analyse est déjà faite : `/saver retry analyse` pour refaire le plan avec validation)" : ""}.`,
    );
  }

  async function restart(target: Target, state: TicketState): Promise<void> {
    const { project, iid, key } = target;
    await git.removeWorktree(project, `${state.worktreePath}.avant`).catch(() => undefined);
    await git.removeWorktree(project, state.worktreePath).catch((err) => log.warn({ err, ticket: key }, `Worktree de ${key} non supprimé`));
    await gitlab.deleteBranch(project.id, state.branch);
    await store.remove(key);
    await updateRecord(key, (r) => {
      delete r.pending;
      delete r.priority;
    });
    await gitlab.addLabel(project.id, iid, config.triggerLabel);
  }

  function statusReply(ctx: Ctx): string {
    const { state, running, target } = ctx;
    if (!state) return `Ticket pas encore pris en charge : mettez le label \`${config.triggerLabel}\` pour le lancer.`;
    const next = running ? TICKET_PHASES[phaseIndex(reachedPhase(state)) + 1] : undefined;
    const effort = effortProfile(config, target.project, state.options);
    const body = statusNoteBody({
      state,
      running: next,
      rework: state.rework !== undefined,
      limits: effort.limits,
      effort: effort.level,
      terms,
    });
    const reason = state.phase === "blocked" ? state.blockedReason?.split("\n")[0] : undefined;
    return reason ? body.replace(SIGNATURE, `> ${reason}\n\n${SIGNATURE}`) : body;
  }

  // -------------------------------------------------------------------------
  // Lecture des commentaires
  // -------------------------------------------------------------------------

  async function reply(target: Target, source: "issue" | "mr", mrIid: number | undefined, text: string): Promise<void> {
    // Les réponses des commandes `status` et `help` sont déjà signées ; les autres reçoivent la signature ici.
    const body = text.includes(SIGNATURE) ? text : commandReply(text);
    if (source === "mr" && mrIid !== undefined) await gitlab.commentMr(target.project.id, mrIid, body);
    else await gitlab.comment(target.project.id, target.iid, body);
  }

  async function react(noteTarget: NoteTarget, noteId: number, emoji: string): Promise<void> {
    try {
      await gitlab.reactToNote(noteTarget, noteId, emoji);
    } catch (err) {
      log.debug({ err, noteId }, `Réaction impossible (${errorMessage(err)})`);
    }
  }

  async function handleNote(target: Target, note: Note, source: "issue" | "mr"): Promise<number> {
    const parsed = parseCommands(note.body);
    if (parsed.length === 0) return 0;
    const first = (await store.load(target.key)) ?? null;
    const mrIid = first?.mrIid;
    const noteTarget: NoteTarget = {
      kind: source,
      projectId: target.project.id,
      iid: source === "mr" && mrIid !== undefined ? mrIid : target.iid,
    };
    if (!isAllowed(note.authorUsername)) {
      log.warn(
        { ticket: target.key, author: note.authorUsername },
        `Commande de ${note.authorUsername} refusée : utilisateur non autorisé`,
      );
      await react(noteTarget, note.id, "no_entry");
      return parsed.length;
    }
    const replies: string[] = [];
    let allOk = true;
    for (const p of parsed) {
      let outcome: Outcome;
      if (!p.ok) outcome = fail(`${p.error}. \`/saver help\` liste les commandes.`);
      else {
        try {
          const state = (await store.load(target.key)) ?? null;
          outcome = await execute(p.command, { target, state, running: runs.has(target.key) });
        } catch (err) {
          log.error({ err, ticket: target.key, command: p.raw }, `Commande « ${p.raw} » en échec : ${errorMessage(err)}`);
          outcome = fail(`La commande \`${p.raw}\` a échoué : ${errorMessage(err).slice(0, 200)}`);
        }
      }
      if (!outcome.ok) allOk = false;
      if (outcome.reply) replies.push(outcome.reply);
      log.info(
        { ticket: target.key, command: p.raw, ok: outcome.ok, author: note.authorUsername },
        `Commande « ${p.raw} » sur ${target.key} : ${outcome.ok ? "ok" : "refusée"}`,
      );
    }
    await react(noteTarget, note.id, allOk ? "white_check_mark" : "x");
    if (replies.length > 0) {
      try {
        await reply(target, source, mrIid, replies.join("\n\n"));
      } catch (err) {
        log.warn({ err, ticket: target.key }, `Réponse à la commande impossible (${errorMessage(err)})`);
      }
    }
    return parsed.length;
  }

  /**
   * Réponse à un blocage « informations manquantes » : l'analyse reprend sans commande. Tous les commentaires
   * postérieurs au blocage comptent, pas seulement ceux de ce passage : une réponse lue pendant la rétro (le
   * ticket tourne encore) est prise en compte au passage suivant. Renvoie 1 si le ticket est relancé, pour
   * réveiller la boucle `watch`.
   */
  async function autoResume(target: Target, notes: Note[]): Promise<number> {
    const state = (await store.load(target.key)) ?? null;
    if (state?.phase !== "blocked" || !state.blockedNeedsInfo || state.resumeRequest) return 0;
    if (runs.has(target.key)) return 0;
    const since = Date.parse(state.blockedAt ?? state.updatedAt);
    const candidates = notes.filter(
      (n) =>
        !n.body.includes(SIGNATURE) && parseCommands(n.body).length === 0 && Date.parse(n.createdAt) >= since && n.authorUsername !== "",
    );
    if (candidates.length === 0) return 0;
    let answer = candidates.find((n) => isAllowed(n.authorUsername));
    if (!answer) {
      const author = (await gitlab.getIssue(target.project.id, target.iid)).authorUsername.toLowerCase();
      answer = candidates.find((n) => n.authorUsername.toLowerCase() === author);
    }
    if (!answer) return 0;
    await saveState({ ...state, resumeRequest: { kind: "retry" } });
    await react({ kind: "issue", projectId: target.project.id, iid: target.iid }, answer.id, "eyes");
    log.info({ ticket: target.key, author: answer.authorUsername }, `${target.key} : réponse reçue, analyse relancée`);
    return 1;
  }

  async function advance(key: string, field: "cursor" | "mrCursor", id: number): Promise<void> {
    await updateRecord(key, (r) => {
      r[field] = Math.max(r[field] ?? 0, id);
    });
  }

  async function handleTarget(target: Target): Promise<number> {
    let handled = 0;
    const record = await commandStore.load(target.key);
    const notes = await gitlab.getIssueNotes(target.project.id, target.iid);
    const fresh = notes.filter((n) => record.cursor === undefined || n.id > record.cursor);
    for (const note of fresh) {
      const n = await handleNote(target, note, "issue");
      handled += n;
      // Curseur avancé tout de suite après une commande : un crash ne la rejoue pas.
      if (n > 0) await advance(target.key, "cursor", note.id);
    }
    const last = fresh[fresh.length - 1];
    if (last) await advance(target.key, "cursor", last.id);
    handled += await autoResume(target, notes);

    const mrIid = (await store.load(target.key))?.mrIid;
    if (mrIid !== undefined) {
      const mrRecord = await commandStore.load(target.key);
      const mrNotes = await gitlab.getMrNotes(target.project.id, mrIid);
      const freshMr = mrNotes.filter((n) => mrRecord.mrCursor === undefined || n.id > mrRecord.mrCursor);
      for (const note of freshMr) {
        const n = await handleNote(target, note, "mr");
        handled += n;
        if (n > 0) await advance(target.key, "mrCursor", note.id);
      }
      const lastMr = freshMr[freshMr.length - 1];
      if (lastMr) await advance(target.key, "mrCursor", lastMr.id);
    }
    return handled;
  }

  async function targets(): Promise<Target[]> {
    const out = new Map<string, Target>();
    const t0 = now().getTime();
    for (const state of await store.list()) {
      const project = config.projects.find((p) => p.name === state.projectName);
      if (!project) continue;
      const listening =
        state.phase !== "finalized" || (state.mrIid !== undefined && t0 - Date.parse(state.updatedAt) < DELIVERED_LISTEN_MS);
      if (listening) out.set(state.key, { project, iid: state.iid, key: state.key });
    }
    try {
      for (const q of await queuedIssues(config, gitlab)) {
        const key = ticketKey(q.project.name, q.iid);
        if (!out.has(key)) out.set(key, { project: q.project, iid: q.iid, key });
      }
    } catch (err) {
      log.warn({ err }, `File d'attente illisible pour les commandes : ${errorMessage(err)}`);
    }
    return [...out.values()];
  }

  async function pollOnce(): Promise<number> {
    if (!config.commands.enabled) return 0;
    let handled = 0;
    for (const target of await targets()) {
      try {
        handled += await handleTarget(target);
      } catch (err) {
        log.warn({ err, ticket: target.key }, `Lecture des commandes de ${target.key} impossible : ${errorMessage(err)}`);
      }
    }
    return handled;
  }

  return {
    poll() {
      // Un seul passage à la fois : le poller de fond et celui de la boucle ne se chevauchent jamais.
      const next = chain.then(pollOnce, pollOnce);
      chain = next.catch(() => undefined);
      return next;
    },
    registerRun(key, control) {
      runs.set(key, control);
      return () => {
        runs.delete(key);
      };
    },
    async afterProcess(key) {
      const paused = stopRequested.delete(key);
      if (paused) {
        const state = await store.load(key);
        if (state && isInProgress(state) && !state.pause) await saveState({ ...state, pause: { reason: "stop" } });
      }
      await updateRecord(key, (r) => {
        delete r.priority;
      });
    },
  };
}

function describeOptions(o: TicketOptions): string {
  if (o.plan) return "Mode plan";
  if (o.effort) return `Niveau d'effort ${o.effort}`;
  if (o.opus) return "Opus pour toutes les phases";
  if (o.noChrome) return "Sans Chrome";
  if (o.budgetMin !== undefined)
    return `Budget de ${o.budgetMin >= 60 && o.budgetMin % 60 === 0 ? `${o.budgetMin / 60} h` : `${o.budgetMin} min`}`;
  return "Option";
}
