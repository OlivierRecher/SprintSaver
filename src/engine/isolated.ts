/** Passage isolé (`run --isolated`, ADR amendement 15) : la MR, rien sur le ticket ni en commentaire. */
import type { GitLabApi } from "../contracts.js";
import type { TicketProcessorDeps } from "./processor.js";

type WithheldWrite =
  | "addLabel"
  | "removeLabel"
  | "setStatus"
  | "updateIssueDescription"
  | "comment"
  | "postNote"
  | "updateNote"
  | "reactToNote"
  | "commentMr"
  | "replyToMrThread"
  | "resolveMrThread"
  | "deleteBranch";

export function isolatedForge(forge: GitLabApi, report: (message: string) => void): GitLabApi {
  const withheld: Pick<GitLabApi, WithheldWrite> = {
    addLabel: async (_projectId, iid, label) => report(`#${iid} : label « ${label} » non posé`),
    removeLabel: async (_projectId, iid, label) => report(`#${iid} : label « ${label} » non retiré`),
    setStatus: async (_project, iid, role) => report(`#${iid} : statut « ${role} » non posé`),
    updateIssueDescription: async (_projectId, iid) => report(`#${iid} : description du ticket non modifiée`),
    comment: async (_projectId, iid, body) => report(`#${iid} : commentaire non posté :\n${body}`),
    postNote: async () => 0,
    updateNote: async () => {},
    reactToNote: async () => {},
    commentMr: async (_projectId, mrIid, body) => report(`!${mrIid} : commentaire non posté :\n${body}`),
    replyToMrThread: async (_projectId, mrIid, _threadId, body) => report(`!${mrIid} : réponse non postée :\n${body}`),
    resolveMrThread: async () => {},
    deleteBranch: async (_projectId, branch) => report(`branche ${branch} non supprimée`),
  };
  return new Proxy(forge, {
    get(target, prop) {
      if (Object.hasOwn(withheld, prop)) return withheld[prop as WithheldWrite];
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function isolatedDeps(deps: TicketProcessorDeps, report: (message: string) => void): TicketProcessorDeps {
  const { commandStore: _pendingOptionsStayForWatch, ...rest } = deps;
  return {
    ...rest,
    gitlab: isolatedForge(deps.gitlab, report),
    ...(deps.extensions ? { extensions: { ...deps.extensions, emit: async () => {} } } : {}),
  };
}
