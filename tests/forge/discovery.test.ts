import { describe, expect, it } from "vitest";
import { createForgeDiscovery } from "../../src/forge/discovery.js";
import type { ProjectInfo } from "../../src/gitlab/discovery.js";
import { fakeFetch, type FakeRoute } from "../helpers/fake-fetch.js";

function discovery(kind: "github" | "gitlab", url: string, routes: FakeRoute[] = []) {
  const ff = fakeFetch(routes);
  return { d: createForgeDiscovery(kind, url, "tok", { fetch: ff.fetch, sleep: async () => {}, retryDelayMs: 1 }), calls: ff.calls };
}

const repo: ProjectInfo = {
  forge: "github",
  id: 7,
  name: "app",
  pathWithNamespace: "acme/app",
  httpUrl: "https://github.com/acme/app.git",
  webUrl: "https://github.com/acme/app",
  defaultBranch: "main",
};

describe("createForgeDiscovery", () => {
  it("GitHub : dépôt désigné par owner/repo, pas de statut natif, adresses de l'API de l'instance", async () => {
    const { d, calls } = discovery("github", "https://ghe.example.com", [
      { method: "POST", path: "/api/v3/repos/acme/app/labels", respond: { status: 201, json: {} } },
      { path: "/api/v3/repos/acme/app/contents/.github/workflows", respond: { status: 404 } },
    ]);
    expect(d.kind).toBe("github");
    expect(await d.listStatuses(repo)).toEqual([]);
    expect(await d.createLabel(repo, { name: "auto::ready", color: "#0e8a16" })).toBe(true);
    expect(await d.ciConfig(repo)).toEqual({ source: "none", yaml: "" });
    expect(calls.map((c) => c.url)).toEqual([
      "https://ghe.example.com/api/v3/repos/acme/app/labels",
      "https://ghe.example.com/api/v3/repos/acme/app/contents/.github/workflows?ref=main",
    ]);
  });

  it("GitLab : implémentation GitLab, label existant (409) → false", async () => {
    const { d, calls } = discovery("gitlab", "https://gitlab.example.com", [
      { method: "POST", path: "/projects/7/labels", respond: { status: 409, json: { message: "Label already exists" } } },
    ]);
    expect(d.kind).toBe("gitlab");
    expect(await d.createLabel({ ...repo, forge: "gitlab" }, { name: "auto::ready", color: "#0e8a16" })).toBe(false);
    expect(calls[0]!.url).toBe("https://gitlab.example.com/api/v4/projects/7/labels");
  });
});
