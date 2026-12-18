import { describe, expect, it } from "vitest";
import { ForgeAuthError, type ExecFn } from "../../src/forge/auth.js";
import { GhAuthError, ghHost, ghToken, ghVersion, parseGhToken, readGhToken } from "../../src/github/gh-auth.js";

const exec =
  (res: { code: number; stdout?: string; stderr?: string }, calls: string[][] = []): ExecFn =>
  async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { stdout: "", stderr: "", ...res };
  };

describe("ghHost", () => {
  it("github.com pour github.com et son API, sinon l'hôte de l'instance", () => {
    expect(ghHost("https://github.com")).toBe("github.com");
    expect(ghHost("https://api.github.com/")).toBe("github.com");
    expect(ghHost("https://www.github.com/acme/app")).toBe("github.com");
    expect(ghHost("https://GHE.Example.com:8443/acme")).toBe("ghe.example.com:8443");
    expect(ghHost("https://acme.ghe.com")).toBe("acme.ghe.com");
  });

  it("l'adresse d'API d'une instance ghe.com donne l'hôte de l'instance, comme pour github.com", () => {
    expect(ghHost("https://api.acme.ghe.com")).toBe("acme.ghe.com");
  });
});

describe("parseGhToken", () => {
  it("rend le jeton seul de `gh auth token` (ligne unique, espaces retirés)", () => {
    expect(parseGhToken("gho_AbC123xyz\n")).toBe("gho_AbC123xyz");
    expect(parseGhToken("  github_pat_11AAAA_bbbb-cc.dd  ")).toBe("github_pat_11AAAA_bbbb-cc.dd");
  });

  it("refuse une sortie vide, trop courte, sur plusieurs lignes ou avec des espaces", () => {
    expect(parseGhToken("")).toBeNull();
    expect(parseGhToken("abc")).toBeNull();
    expect(parseGhToken("gho_first_token\ngho_second_token")).toBeNull();
    expect(parseGhToken("no oauth token found")).toBeNull();
  });
});

describe("readGhToken", () => {
  it("appelle `gh auth token --hostname <hôte>`", async () => {
    const calls: string[][] = [];
    expect(await readGhToken("ghe.example.com", exec({ code: 0, stdout: "gho_enterprise_token\n" }, calls))).toBe("gho_enterprise_token");
    expect(calls).toEqual([["gh", "auth", "token", "--hostname", "ghe.example.com"]]);
  });

  it("gh absent (code 127) : message d'installation", async () => {
    const err = await readGhToken("github.com", exec({ code: 127 })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GhAuthError);
    expect(err).toBeInstanceOf(ForgeAuthError);
    expect((err as Error).message).toMatch(/gh introuvable.*brew install gh.*gh auth login/);
  });

  it("gh pas connecté ou sortie illisible : commande de connexion pour l'hôte", async () => {
    for (const res of [
      { code: 1, stderr: "no oauth token found for github.com" },
      { code: 0, stdout: "something unexpected here" },
    ]) {
      const err = await readGhToken("github.com", exec(res)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GhAuthError);
      expect((err as Error).message).toBe(
        "gh n'est pas connecté à github.com : lance `gh auth login --hostname github.com`, puis relance.",
      );
    }
  });
});

describe("ghToken", () => {
  it("un seul appel à gh tant que le jeton est valide, relecture sur refresh, échec non mis en cache", async () => {
    let n = 0;
    const answers = [{ code: 1 }, { code: 0, stdout: "gho_first_token" }, { code: 0, stdout: "gho_second_token" }];
    const provider = ghToken("github.com", async () => ({ stdout: "", stderr: "", ...answers[n++]! }));
    expect(provider.label).toBe("connexion gh (github.com)");
    await expect(provider.get()).rejects.toBeInstanceOf(GhAuthError);
    expect(await provider.get()).toBe("gho_first_token");
    expect(await provider.get()).toBe("gho_first_token");
    expect(n).toBe(2);
    expect(await provider.refresh()).toBe("gho_second_token");
    expect(await provider.get()).toBe("gho_second_token");
    expect(n).toBe(3);
  });
});

describe("ghVersion", () => {
  it("première ligne de `gh --version`, null si gh est absent", async () => {
    expect(
      await ghVersion(exec({ code: 0, stdout: "gh version 2.80.0 (2026-11-01)\nhttps://github.com/cli/cli/releases/tag/v2.80.0\n" })),
    ).toBe("gh version 2.80.0 (2026-11-01)");
    expect(await ghVersion(exec({ code: 127 }))).toBeNull();
  });
});
