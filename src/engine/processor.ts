/**
 * Point d'entrée du moteur pour un ticket (ADR § 7, § 8) : choisit comment le reprendre (nouveau ticket,
 * blocage, reprise après interruption, `retry`, `skip`, `/saver fix`), puis laisse `TicketRun` enchaîner les
 * étapes de `steps/`.
 *
 * Au démarrage d'un nouveau ticket, le ticket est lu AVANT le retrait du label (un GitLab indisponible ne fait
 * pas perdre le ticket) ; puis, comme à la reprise d'un ticket bloqué, le label déclencheur est retiré AVANT de
 * créer ou de réinitialiser l'état (sans retrait, pas de prise en charge), et remis si l'état ne peut pas être
 * enregistré.
 */
import type { AgentRunner, CommandStore, Extensions, GitLabApi, GitOps, RunRecorder, StateStore, TicketState } from "../contracts.js";
import type { Config, ProjectConfig } from "../config/schema.js";
import type { TicketEffort } from "../config/effort.js";
import { ticketKey } from "../config/paths.js";
import { log } from "../log.js";
import { commandReply } from "../domain/comments.js";
import { InvalidRunOption } from "./errors.js";
import { canSkipReview, inCiStage, retryTarget } from "./resume.js";
import { TicketRun } from "./run.js";
import * as start from "./start.js";
import { rework } from "./steps/rework.js";
import { errorMessage } from "./util.js";
import { forgeTerms } from "../domain/forge-terms.js";

export { InvalidRunOption } from "./errors.js";
export { mrTitle } from "./mr.js";

export interface TicketProcessorDeps {
  config: Config;
  gitlab: GitLabApi;
  git: GitOps;
  agent: AgentRunner;
  store: StateStore;
  recorder: RunRecorder;
  now?: () => Date;
  /** Options demandées avant la prise en charge (`/saver plan`…), reprises à la création de l'état. */
  commandStore?: CommandStore;
  /** Apports des plugins : checks, reviewers, événements (ADR, amendement 9). Absent : aucun. */
  extensions?: Extensions;
  /** Dossier où vivent les skills de l'utilisateur, où la rétro propose ses patchs. Défaut : ~/.sprintsaver. */
  userHome?: string;
}

export interface ProcessOptions {
  /** Lancement explicite (`sprintsaver run`), label présent ou non. */
  manual?: boolean;
  /** Arrêt demandé : on s'arrête proprement après la phase en cours (état sauvegardé). */
  signal?: AbortSignal;
  /** Arrêt immédiat (2e Ctrl+C) : la session agent en cours est interrompue, le ticket reste repris tel quel. */
  abortNow?: AbortSignal;
  /**
   * `run --accept-ci` : le ticket bloqué (ou interrompu) pendant la CI est livré sans pipeline vert. Le HEAD
   * poussé est accepté tel quel, pour tout ce passage (y compris après un rebase), et la MR le signale.
   */
  acceptCi?: boolean;
  /** `run --effort` : niveau d'effort du ticket (ADR, amendement 13), gardé dans ses options pour la suite. */
  effort?: TicketEffort;
  /** `run --isolated` (ADR, amendement 15). */
  isolated?: boolean;
}

export interface TicketProcessor {
  process(project: ProjectConfig, iid: number, opts?: ProcessOptions): Promise<TicketState>;
}

export function createTicketProcessor(deps: TicketProcessorDeps): TicketProcessor {
  return {
    async process(project, iid, opts = {}) {
      const key = ticketKey(project.name, iid);
      const existing = await deps.store.load(key);
      const req = existing?.resumeRequest;
      const reworking =
        existing !== null &&
        ((existing.phase === "finalized" && req?.kind === "fix") || (existing.phase === "blocked" && existing.rework !== undefined));

      if (existing?.phase === "finalized" && !reworking) {
        await alreadyDelivered(deps, project, existing);
        return existing;
      }

      // Demande de reprise devenue impossible (l'état a changé depuis la commande) : abandonnée avec un
      // commentaire, sinon elle serait reprise à chaque cycle sans jamais aboutir.
      if (existing && req) {
        const problem = unusableRequest(existing, req);
        if (problem) {
          const { resumeRequest: _dropped, ...kept } = existing;
          await deps.store.save(kept);
          await deps.gitlab
            .comment(project.id, iid, commandReply(`La commande n'a pas pu s'appliquer : ${problem}.`))
            .catch((err) => log.warn({ err, ticket: key }, `Commentaire de refus impossible (${errorMessage(err)})`));
          log.warn({ ticket: key, request: req.kind }, `${key} : demande « ${req.kind} » abandonnée : ${problem}`);
          return kept;
        }
      }

      let acceptCi = opts.acceptCi === true;
      if (acceptCi) {
        if (!existing || !inCiStage(existing)) {
          throw new InvalidRunOption(
            `--accept-ci ne s'applique qu'à un ticket arrêté ou bloqué pendant la CI (${key} : ${existing ? existing.phase : "jamais traité"}).`,
          );
        }
      } else if (req?.kind === "skip-ci" && existing) {
        if (inCiStage(existing)) acceptCi = true;
        else log.warn({ ticket: key, phase: existing.phase }, `${key} : « skip ci » ignoré, le ticket n'est plus à l'étape CI`);
      }

      const run = new TicketRun(deps, project, iid, opts.signal, opts.abortNow);
      await run.init();
      run.acceptCi = acceptCi;
      run.isolated = opts.isolated === true;
      if (existing && reworking) {
        await start.startRework(run, existing, req?.kind === "fix" ? req.guidance : undefined);
        if (opts.effort) await run.setEffort(opts.effort);
        try {
          await rework(run);
        } catch (err) {
          await run.handleFailure(err);
        }
        return run.state;
      }
      let startPicking = false;
      if (existing && acceptCi) {
        await start.takeTriggerLabel(run);
        await start.resumeAcceptingCi(run, existing);
      } else if (!existing) {
        const issue = await deps.gitlab.getIssue(project.id, iid);
        await start.takeTriggerLabel(run);
        await start.restoreLabelOnFailure(run, () => start.createState(run, issue));
        startPicking = true;
      } else if (existing.phase === "blocked") {
        await start.takeTriggerLabel(run);
        const retry = req?.kind === "retry" ? req : undefined;
        await start.restoreLabelOnFailure(run, async () => {
          if (req?.kind === "skip-review") await start.resumeSkippingReview(run, existing);
          else if (retry?.from) await start.resumeFrom(run, existing, retry.from, retry.guidance);
          else await start.resumeBlocked(run, existing, retry?.guidance);
        });
        startPicking = true;
      } else {
        // Reprise d'un ticket interrompu ou en pause : remettre le label ou `go` / `retry` vaut reprise.
        const retry = req?.kind === "retry" ? req : undefined;
        if (req?.kind === "skip-review") {
          await start.resumeSkippingReview(run, existing);
          startPicking = true;
        } else if (retry?.from) {
          await start.resumeFrom(run, existing, retry.from, retry.guidance);
          startPicking = true;
        } else {
          run.adopt(existing);
          await start.clearRequests(run, retry?.guidance);
          // Crash juste après la création de l'état : le statut « en cours » n'a peut-être pas été posé.
          startPicking = existing.phase === "picked";
        }
        log.info({ ticket: key, phase: existing.phase }, `Reprise de ${key} après la phase « ${existing.phase} »`);
      }
      if (opts.effort) await run.setEffort(opts.effort);
      if (opts.manual) log.info({ ticket: key, effort: run.effort.level }, `Traitement manuel de ${key} (effort ${run.effort.level})`);
      return run.execute(startPicking);
    },
  };
}

/** Raison pour laquelle la demande de reprise ne peut pas s'appliquer à l'état actuel, ou null. */
function unusableRequest(state: TicketState, req: NonNullable<TicketState["resumeRequest"]>): string | null {
  if (req.kind === "retry" && req.from) {
    const target = retryTarget(req.from, state);
    return target.ok ? null : target.reason;
  }
  if (req.kind === "skip-review" && !canSkipReview(state)) return "la review ne peut plus être sautée à ce stade";
  if (req.kind === "fix" && (state.phase !== "finalized" || state.mrIid === undefined) && state.rework === undefined) {
    return "le ticket n'est plus livré avec sa MR";
  }
  return null;
}

async function alreadyDelivered(deps: TicketProcessorDeps, project: ProjectConfig, state: TicketState): Promise<void> {
  if (state.resumeRequest) {
    // Demande périmée sur un ticket livré : retirée, pour ne pas être reprise à chaque cycle.
    const { resumeRequest: _stale, ...kept } = state;
    await deps.store.save(kept);
  }
  log.info({ ticket: state.key, mr: state.mrUrl }, `${state.key} est déjà livré : rien à faire`);
  const body = [
    `Ce ticket a déjà été livré par SprintSaver${state.mrUrl ? ` : ${state.mrUrl}` : ""}.`,
    "",
    `Pour retoucher la ${forgeTerms(deps.config.forge.kind).mr} : commentez-la puis \`/saver fix\`. Pour tout refaire de zéro : \`/saver restart confirm\` (branche et état supprimés).`,
  ].join("\n");
  try {
    await deps.gitlab.comment(project.id, state.iid, body);
  } catch (err) {
    log.error({ err, ticket: state.key }, "Commentaire « déjà livré » impossible");
  }
  try {
    await deps.gitlab.removeLabel(project.id, state.iid, deps.config.triggerLabel);
  } catch (err) {
    log.debug({ err, ticket: state.key }, "Retrait du label impossible (absent ?)");
  }
}
