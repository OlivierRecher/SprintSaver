/**
 * Étape « analysed » : classement des cases à cocher (testables ou non), plan, questions bloquantes,
 * commentaire de prise en charge. Mode plan : pause jusqu'à `/saver go`.
 */
import type { AnalysisResult } from "../../contracts.js";
import { ticketCheckboxes } from "../../domain/checkboxes.js";
import { pickupComment } from "../../domain/comments.js";
import { AnalyseOutput } from "../../phases/schemas.js";
import { buildAnalysePrompt } from "../../phases/prompts.js";
import { TicketBlocked } from "../errors.js";
import type { TicketRun } from "../run.js";
import { typeFromIssue } from "../util.js";

export async function analyse(run: TicketRun): Promise<void> {
  const ticket = await run.ticketContext();
  // Cases de la description et des commentaires ; sans case, l'analyse s'appuie sur le texte du ticket.
  const boxes = ticketCheckboxes(ticket.issue.description, ticket.notes);

  const hint = typeFromIssue(ticket.issue, run.project);
  const res = await run.runAgent(
    "analyse",
    AnalyseOutput,
    buildAnalysePrompt({ ticket, criteria: boxes, typeHint: hint }),
    (o) => [
      `type ${hint?.type ?? o.type} (source ${hint?.source ?? "agent"})`,
      `${o.criteria.filter((c) => c.testable).length} critère(s) testable(s) sur ${boxes.length}`,
      ...(o.blockingQuestions.length > 0 ? [`${o.blockingQuestions.length} question(s) bloquante(s)`] : []),
    ],
    // Type pas tranché par les labels : les deux skills de type (recherche de précédents du skill bug).
    { ticketType: hint?.type ?? "feature", typeSkills: hint ? undefined : ["bug", "feature"] },
  );
  const out = res.output;
  const analysis: AnalysisResult = {
    type: hint?.type ?? out.type,
    typeSource: hint?.source ?? "agent",
    summary: out.summary,
    plan: out.plan,
    criteria: boxes.map((b) => {
      const c = out.criteria.find((x) => x.index === b.index);
      return {
        index: b.index,
        text: b.text,
        checkedInitially: b.checked,
        ...(b.noteId !== undefined ? { noteId: b.noteId, noteAuthor: b.noteAuthor } : {}),
        testable: c?.testable ?? false,
        reason: c?.reason ?? "non classé par l'analyse",
      };
    }),
    precedents: out.precedents,
    assumptions: out.assumptions,
    blockingQuestions: out.blockingQuestions,
  };
  run.state.analysis = analysis;
  await run.save();

  if (out.blockingQuestions.length > 0) {
    throw new TicketBlocked({
      kind: "needs-info",
      reason: "ambiguïtés bloquantes dans le ticket",
      questions: out.blockingQuestions,
    });
  }

  const awaitingGo = run.state.options?.plan === true;
  if (!run.state.pickupCommented) {
    await run.deps.gitlab.comment(run.project.id, run.iid, pickupComment(analysis, run.state.branch, { awaitingGo }));
    run.state.pickupCommented = true;
    await run.save();
  }
  // Mode plan : le plan est publié, la suite attend `/saver go` (execute s'arrête sur la pause).
  if (awaitingGo) run.state.pause = { reason: "plan" };
}
