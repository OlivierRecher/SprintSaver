/**
 * Vocabulaire de la forge dans les textes visibles (ADR, amendement 12) : « MR » sur GitLab, « PR » sur GitHub. Les
 * deux sont féminins en français : les phrases restent les mêmes.
 */
import type { ForgeKind } from "../config/schema.js";

export interface ForgeTerms {
  kind: ForgeKind;
  forge: "GitLab" | "GitHub";
  /** CLI qui porte la connexion. */
  cli: "glab" | "gh";
  mr: "MR" | "PR";
  mrLong: "merge request" | "pull request";
  /** Préfixe du numéro d'une MR dans une référence (`!12`, `#12`). */
  mrRef: "!" | "#";
}

export const GITLAB_TERMS: ForgeTerms = {
  kind: "gitlab",
  forge: "GitLab",
  cli: "glab",
  mr: "MR",
  mrLong: "merge request",
  mrRef: "!",
};

export const GITHUB_TERMS: ForgeTerms = {
  kind: "github",
  forge: "GitHub",
  cli: "gh",
  mr: "PR",
  mrLong: "pull request",
  mrRef: "#",
};

export function forgeTerms(kind: ForgeKind | undefined): ForgeTerms {
  return kind === "github" ? GITHUB_TERMS : GITLAB_TERMS;
}
