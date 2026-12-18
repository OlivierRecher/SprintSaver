import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../../src/config/schema.js";
import type { ExecFn } from "../../src/forge/auth.js";
import { createForgeApi, forgeCli, forgeToken, gitBasicUser } from "../../src/forge/connect.js";
import { GitHubApiImpl } from "../../src/github/api.js";
import { GhAuthError } from "../../src/github/gh-auth.js";
import { GitLabApiImpl } from "../../src/gitlab/api.js";
import { GlabAuthError } from "../../src/gitlab/glab-auth.js";
import { fakeFetch } from "../helpers/fake-fetch.js";

describe("forgeCli", () => {
  it("GitHub : gh, hôte de connexion de l'instance, connexion avec le scope workflow", () => {
    const gh = forgeCli("github");
    expect([gh.kind, gh.forgeName, gh.name, gh.install]).toEqual(["github", "GitHub", "gh", "brew install gh"]);
    expect(gh.host("https://api.github.com")).toBe("github.com");
    expect(gh.loginArgs("github.com")).toEqual(["auth", "login", "--hostname", "github.com", "--scopes", "workflow"]);
    expect(gh.authError("x")).toBeInstanceOf(GhAuthError);
  });

  it("GitLab : glab, hôte de l'URL", () => {
    const glab = forgeCli("gitlab");
    expect([glab.kind, glab.forgeName, glab.name, glab.install]).toEqual(["gitlab", "GitLab", "glab", "brew install glab"]);
    expect(glab.host("https://gitlab.example.com:8443/")).toBe("gitlab.example.com:8443");
    expect(glab.loginArgs("gitlab.com")).toEqual(["auth", "login", "--hostname", "gitlab.com"]);
    expect(glab.authError("x")).toBeInstanceOf(GlabAuthError);
  });
});

describe("forgeToken", () => {
  it("demande le jeton à la CLI de la forge configurée, pour son hôte de connexion", async () => {
    const calls: string[][] = [];
    const exec: ExecFn = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: "gho_from_gh_token\n", stderr: "" };
    };
    const token = forgeToken({ kind: "github", url: "https://www.github.com" }, exec);
    expect(token.label).toBe("connexion gh (github.com)");
    expect(await token.get()).toBe("gho_from_gh_token");
    expect(calls).toEqual([["gh", "auth", "token", "--hostname", "github.com"]]);
  });
});

describe("createForgeApi", () => {
  it("client GitHub (jeton Bearer sur api.github.com) ou GitLab selon forge.kind", async () => {
    const ff = fakeFetch([{ path: "/user", respond: { json: { id: 5, login: "octo", name: "Octo" } } }]);
    const github = ConfigSchema.parse({ forge: { kind: "github", username: "octo", userId: 5 } });
    const api = createForgeApi(github, "gho_test", { fetch: ff.fetch, sleep: async () => {}, retryDelayMs: 1 });
    expect(api).toBeInstanceOf(GitHubApiImpl);
    expect(await api.currentUser()).toEqual({ id: 5, username: "octo", name: "Octo" });
    expect(ff.calls[0]).toMatchObject({ url: "https://api.github.com/user", headers: { Authorization: "Bearer gho_test" } });

    const gitlab = ConfigSchema.parse({ forge: { username: "me", userId: 1 } });
    expect(createForgeApi(gitlab, "glpat-test")).toBeInstanceOf(GitLabApiImpl);
  });
});

describe("gitBasicUser", () => {
  it("x-access-token pour GitHub, oauth2 pour GitLab", () => {
    expect(gitBasicUser("github")).toBe("x-access-token");
    expect(gitBasicUser("gitlab")).toBe("oauth2");
  });
});
