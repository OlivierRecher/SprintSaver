/** Titre et description de la MR d'un ticket, tirés de son état. */
import type { TicketState } from "../contracts.js";
import type { ForgeTerms } from "../domain/forge-terms.js";
import { renderMrDescription, type DataChange, type ScreenCapture } from "../domain/mr-description.js";

/** Contenu « avant/après » de la description de MR : captures d'écran et changements de données. */
export interface Showcase {
  captures: ScreenCapture[];
  capturesMissing?: string;
  dataChanges: DataChange[];
}

/** Titre de MR : sans préfixe Draft (géré par la forge), suffixé par « (#iid) » s'il n'y est pas déjà. */
export function mrTitle(title: string, iid: number): string {
  const clean = title
    .replace(/^\s*(?:draft:|\[draft\]|\(draft\))\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.includes(`(#${iid})`) ? clean : `${clean} (#${iid})`;
}

export function mrDescription(st: TicketState, inProgress: boolean, summary?: string, showcase?: Showcase, terms?: ForgeTerms): string {
  const a = st.analysis;
  return renderMrDescription({
    iid: st.iid,
    issueUrl: st.webUrl,
    closesIssue: st.isolated !== true,
    summary: summary ?? a?.summary ?? "",
    criteria: a?.criteria ?? [],
    proofs: st.proofs,
    tests: st.tests,
    assumptions: a?.assumptions ?? [],
    nits: st.nits,
    flakyJobs: st.flakyJobs,
    ciNoRunnerPipelineUrl: st.ciNoRunnerPipelineUrl,
    ciAccepted: st.ciAccepted,
    reviewSkipped: st.reviewSkipped,
    captures: showcase?.captures,
    capturesMissing: showcase?.capturesMissing,
    dataChanges: showcase?.dataChanges,
    inProgress,
    terms,
  });
}
