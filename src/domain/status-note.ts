/** Commentaire de statut d'un ticket, mis à jour en place à chaque phase (ADR, amendement 8). */
import type { TicketEffort } from "../config/effort.js";
import { TICKET_PHASES, type TicketPhase, type TicketState } from "../contracts.js";
import { codeSpan, oneLine } from "./markdown.js";
import { SIGNATURE } from "./comments.js";
import { GITLAB_TERMS, type ForgeTerms } from "./forge-terms.js";

interface Stage {
  label: string;
  /** Phases du moteur couvertes par l'étape (la dernière la termine). */
  phases: TicketPhase[];
}

const STAGES: Stage[] = [
  { label: "Analyse", phases: ["analysed"] },
  { label: "Tests", phases: ["tests_written"] },
  { label: "Code", phases: ["implemented", "tests_green"] },
  { label: "Review", phases: ["reviewed"] },
  { label: "CI", phases: ["pushed", "ci_green"] },
  { label: "Livraison", phases: ["finalized"] },
];

const idx = (p: TicketPhase) => TICKET_PHASES.indexOf(p as (typeof TICKET_PHASES)[number]);

export interface StatusNoteInput {
  state: TicketState;
  /** Phase du moteur en cours d'exécution, absente si rien ne tourne. */
  running?: TicketPhase;
  /** Retouche d'une MR livrée en cours (`fix`). */
  rework?: boolean;
  limits: { testFix: number; review: number; ci: number };
  /** Niveau d'effort du ticket (ADR, amendement 13). */
  effort?: TicketEffort;
  /** Vocabulaire de la forge (défaut : GitLab). */
  terms?: ForgeTerms;
}

export function statusNoteBody(input: StatusNoteInput): string {
  const { state, running } = input;
  const mr = (input.terms ?? GITLAB_TERMS).mr;
  const reached = state.phase === "blocked" ? (state.phaseBeforeBlock ?? "picked") : state.phase;
  const reachedIdx = idx(reached);
  const blocked = state.phase === "blocked";
  const delivered = state.phase === "finalized" && !state.rework;
  const paused = state.pause !== undefined;

  const cells = STAGES.map((stage) => {
    const last = idx(stage.phases[stage.phases.length - 1] as TicketPhase);
    const first = idx(stage.phases[0] as TicketPhase);
    if (reachedIdx >= last && !input.rework) return `✅ ${stage.label}`;
    if (input.rework) return `✅ ${stage.label}`;
    if (running && stage.phases.includes(running)) return `⏳ ${stage.label}`;
    if ((blocked || paused) && reachedIdx >= first - 1 && reachedIdx < last) return `${blocked ? "⛔" : "⏸"} ${stage.label}`;
    return `▫️ ${stage.label}`;
  });

  let headline: string;
  if (input.rework) headline = blocked ? "⛔ retouches bloquées" : `⏳ retouches de la ${mr} en cours`;
  else if (delivered) headline = `✅ ${mr} prête à relire`;
  else if (blocked) headline = "⛔ bloqué";
  else if (state.pause?.reason === "plan") headline = "⏸ plan à valider";
  else if (paused) headline = "⏸ en pause";
  else headline = running ? "⏳ en cours" : "⏳ en attente de reprise";

  const minutes = Math.round((state.activeMs ?? 0) / 60_000);
  const facts = [
    `${minutes} min`,
    ...(input.effort ? [`effort ${input.effort}`] : []),
    `test/fix ${state.counters.testFix}/${input.limits.testFix}`,
    `review ${state.counters.review}/${input.limits.review}`,
    `CI ${state.counters.ci}/${input.limits.ci}`,
    ...(state.mrUrl ? [`[${mr}](${state.mrUrl})`] : []),
  ];
  const hints = blocked
    ? [codeSpan("/saver retry"), codeSpan("/saver status")]
    : state.pause
      ? [codeSpan("/saver go"), codeSpan("/saver status")]
      : delivered
        ? [codeSpan("/saver fix")]
        : [codeSpan("/saver stop"), codeSpan("/saver status")];
  return `${[
    `**SprintSaver** · ${headline}`,
    cells.join(" · "),
    facts.join(" · "),
    `<sub>${hints.join(" · ")} · ${oneLine(state.branch)}</sub>`,
    SIGNATURE,
  ].join("\n\n")}\n`;
}
