/**
 * Étape « reviewed » : boucle de review et vérification des critères (ADR § 5).
 *
 * Mode "full" : diff complet + vérification des critères. Mode "delta" : uniquement ce qui a changé depuis la
 * dernière review (`reviewedSha`). Mode "rebase" : diff complet après résolution de conflits. En delta et en
 * rebase, la vérification des critères est refaite si les preuves sont périmées : tests ajustés par une phase
 * de correction (`proofsStale`), ou fichiers de test déclarés touchés par le delta (ou par les conflits résolus).
 */
import { normalize } from "node:path";
import type { CriterionProof, ExtraSkill, Finding, PluginReviewer } from "../../contracts.js";
import { FixOutput, ReviewOutput, VerifyCriteriaOutput } from "../../phases/schemas.js";
import * as P from "../../phases/prompts.js";
import { log } from "../../log.js";
import { TicketBlocked } from "../errors.js";
import { findingFacts, fixFacts } from "../facts.js";
import type { TicketRun } from "../run.js";
import { shortFact } from "../util.js";
import { ensureLocalTestsGreen } from "./tests.js";

export async function reviewLoop(run: TicketRun, initialMode: P.ReviewMode, conflictedFiles?: string[]): Promise<void> {
  const { git } = run.deps;
  const { state, limits } = run;
  const fromSha = state.reviewedSha;
  const mode: P.ReviewMode = initialMode === "delta" && !fromSha ? "full" : initialMode;
  for (;;) {
    run.checkDeadline();
    const head = await git.headSha(run.wt);
    let diff: string;
    if (mode === "delta" && fromSha) {
      diff = head === fromSha ? "" : await git.diffRange(run.wt, fromSha, head);
    } else {
      diff = await git.diffAgainstBase(run.project, run.wt);
    }

    const touched = mode === "delta" ? P.diffFiles(diff) : mode === "rebase" ? (conflictedFiles ?? []) : [];
    if (!state.proofsStale && touchesDeclaredTests(run, touched)) {
      state.proofsStale = true;
      await run.save();
    }
    const analysis = run.analysis();
    const testable = analysis.criteria.filter((c) => c.testable);
    // Aucun critère testable : aucune preuve à refaire.
    if (testable.length === 0) state.proofsStale = false;
    const verifyNeeded = testable.length > 0 && (mode === "full" || state.proofsStale === true);
    const skipReview = mode === "delta" && diff.trim() === "";
    if (skipReview && !verifyNeeded) {
      state.reviewedSha = head;
      await run.save();
      return;
    }

    const ticket = await run.ticketContext();
    const findings: Finding[] = [];
    if (!skipReview) {
      const prompt = P.buildReviewPrompt({ ticket, analysis, diff, mode, conflictedFiles });
      // Niveau d'effort (ADR, amendement 13) : sessions de review indépendantes, chacune sans le contexte des autres.
      const { reviewSessions, pluginReviewers } = run.effort.steps;
      for (let n = 1; n <= reviewSessions; n++) {
        const review = await run.runAgent("review", ReviewOutput, prompt, (o) =>
          findingFacts(o.findings, mode, reviewSessions > 1 ? `session ${n}/${reviewSessions}` : undefined),
        );
        findings.push(...review.output.findings.map((f) => ({ ...f })));
      }
      // Reviewers des plugins (ADR, amendement 9) : même diff, même sortie, chacun guidé par son angle.
      const reviewers = pluginReviewers ? run.extensions.reviewers(run.project.name) : [];
      for (const r of reviewers) {
        const extra = await run.runAgent("review", ReviewOutput, prompt, (o) => findingFacts(o.findings, mode, r.name), {
          extraSkills: [reviewerSkill(r)],
        });
        findings.push(...extra.output.findings.map((f) => ({ ...f, description: `[${r.name}] ${f.description}` })));
      }
    }

    let proofs: CriterionProof[] | undefined;
    if (verifyNeeded) {
      const verify = await run.runAgent(
        "verify-criteria",
        VerifyCriteriaOutput,
        P.buildVerifyCriteriaPrompt({ ticket, analysis, tests: state.tests }),
        (o) => {
          const unproven = o.proofs.filter((p) => !p.proven);
          return [
            `${o.proofs.filter((p) => p.proven).length}/${testable.length} critère(s) prouvé(s)`,
            ...unproven.map((p) => shortFact(`critère [${p.index}] non prouvé : ${p.reason}`)),
          ];
        },
      );
      proofs = testable.map(
        (c) =>
          verify.output.proofs.find((p) => p.index === c.index) ?? {
            index: c.index,
            proven: false,
            tests: [],
            reason: "non évalué par la vérification",
          },
      );
      for (const p of proofs.filter((x) => !x.proven)) {
        const text = analysis.criteria.find((c) => c.index === p.index)?.text ?? "";
        findings.push({
          severity: "blocking",
          category: "criterion",
          description: `Critère [${p.index}] non prouvé par un test (« ${text} ») : ${p.reason}`,
        });
      }
    }

    const blocking = dedupeFindings(findings.filter((f) => f.severity === "blocking"));
    const nits = findings.filter((f) => f.severity !== "blocking");
    if (blocking.length === 0) {
      state.nits = dedupeFindings(mode === "full" ? nits : [...state.nits, ...nits]);
      if (proofs) {
        state.proofs = proofs;
        state.proofsStale = false;
      }
      state.reviewedSha = await git.headSha(run.wt);
      await run.save();
      return;
    }

    state.counters.review += 1;
    await run.save();
    if (state.counters.review > limits.review) {
      throw new TicketBlocked({
        kind: "generic",
        limit: true,
        reason: `plafond d'itérations de review atteint (${limits.review})`,
        details: blocking.map((f) =>
          shortFact(`${f.file ? `${f.file}${f.line !== undefined ? `:${f.line}` : ""} : ` : ""}${f.description}`, 300),
        ),
        review: true,
      });
    }

    const fix = await run.runAgent(
      "review-fix",
      FixOutput,
      P.buildReviewFixPrompt({ ticket, analysis, tests: state.tests, findings: blocking, iteration: state.counters.review }),
      fixFacts,
    );
    run.adoptAdjustedTests(fix.output.testsAdjusted);
    await run.save();
    await run.commit(`fix(review): corrige les retours de review (#${run.iid})`);
    await ensureLocalTestsGreen(run);
  }
}

/** Skill d'un reviewer de plugin : son angle prime sur la review générale, déjà faite par une autre session. */
function reviewerSkill(r: PluginReviewer): ExtraSkill {
  return {
    id: `reviewer:${r.plugin}/${r.name}`,
    title: `Angle de review : ${r.name} (plugin ${r.plugin})`,
    text: `Une autre session fait la review générale. Concentre-toi sur cet angle et ne remonte que ce qui le concerne.\n\n${r.skill}`,
  };
}

/**
 * Une review est-elle due sur `head` ? Oui si les preuves sont périmées ou si HEAD n'est pas celui de la
 * dernière review (correctif commité puis crash ou 2e Ctrl+C avant la fin de sa review). Exception : une
 * résolution de conflits de rebase en attente (`pendingRebaseReview`), relue par la review « rebase ».
 */
export function reviewDue(run: TicketRun, head: string): boolean {
  if (run.state.pendingRebaseReview) return false;
  return run.state.proofsStale === true || run.state.reviewedSha !== head;
}

/** Tests puis review du delta (et vérification des critères si les preuves sont périmées) si une review est due. */
export async function ensureReviewed(run: TicketRun): Promise<void> {
  const head = await run.deps.git.headSha(run.wt);
  if (!reviewDue(run, head)) return;
  log.info(
    { ticket: run.key, head, reviewedSha: run.state.reviewedSha, proofsStale: run.state.proofsStale },
    "Travail non relu depuis la dernière review (reprise après interruption ?) : tests et review du delta",
  );
  await ensureLocalTestsGreen(run);
  await reviewLoop(run, "delta");
}

/** Un des fichiers donnés est-il un fichier de test déclaré pour ce ticket ? */
function touchesDeclaredTests(run: TicketRun, files: string[]): boolean {
  if (files.length === 0 || run.state.tests.length === 0) return false;
  const norm = (f: string) => normalize(f).replace(/^\.\//, "");
  const declared = new Set(run.state.tests.map((t) => norm(t.file)));
  return files.some((f) => declared.has(norm(f)));
}

function dedupeFindings(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const k = `${f.file ?? ""}:${f.line ?? ""}:${f.description}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
