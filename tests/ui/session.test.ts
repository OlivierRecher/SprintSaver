import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeToolUse, parseSessionTail, readLatestSession } from "../../src/ui/session.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const toolUse = (name: string, input: Record<string, unknown>, timestamp: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp,
    message: {
      content: [
        { type: "text", text: "…" },
        { type: "tool_use", name, input },
      ],
    },
  });

describe("describeToolUse", () => {
  it("chemins relatifs au worktree, description de Bash plutôt que la commande", () => {
    expect(describeToolUse("Edit", { file_path: "/wt/src/cart.ts" }, "/wt")).toEqual({ tool: "Edit", detail: "src/cart.ts" });
    expect(describeToolUse("Bash", { command: "npm test -- cart", description: "Lance les tests du panier" })).toEqual({
      tool: "Bash",
      detail: "Lance les tests du panier",
    });
    expect(describeToolUse("mcp__gitlab__get_issue", {})).toEqual({ tool: "GitLab", detail: "get issue" });
    expect(describeToolUse("TodoWrite", {})).toBeNull();
  });

  it("une commande longue tient sur une ligne", () => {
    const detail = describeToolUse("Bash", { command: `echo ${"x".repeat(200)}\nls` })?.detail ?? "";
    expect(detail.length).toBeLessThanOrEqual(90);
    expect(detail).not.toContain("\n");
  });
});

describe("parseSessionTail", () => {
  it("derniers appels d'abord, ligne coupée ignorée", () => {
    const text = [
      'ype":"assistant","message":{"content":[]}}',
      JSON.stringify({ type: "sprintsaver_session_start", at: "2026-12-15T09:58:00Z", phase: "test-fix", iteration: 2 }),
      JSON.stringify({ type: "system", subtype: "init", cwd: "/wt" }),
      toolUse("Read", { file_path: "/wt/tests/cart.test.ts" }, "2026-12-15T09:58:10Z"),
      toolUse("Edit", { file_path: "/wt/src/cart.ts" }, "2026-12-15T09:58:40Z"),
      toolUse("Bash", { command: "npm test -- cart" }, "2026-12-15T09:59:00Z"),
    ].join("\n");
    const parsed = parseSessionTail(text, 2);
    expect(parsed.startedAt).toBe("2026-12-15T09:58:00Z");
    expect(parsed.actions).toEqual([
      { tool: "Bash", detail: "npm test -- cart", at: "2026-12-15T09:59:00Z" },
      { tool: "Edit", detail: "src/cart.ts", at: "2026-12-15T09:58:40Z" },
    ]);
  });
});

describe("readLatestSession", () => {
  it("lit le transcript le plus récent du dossier, pas les résumés", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ss-session-"));
    dirs.push(dir);
    await writeFile(join(dir, "implement-1.jsonl"), `${toolUse("Write", { file_path: "a.ts" }, "2026-12-15T09:00:00Z")}\n`);
    await writeFile(join(dir, "test-fix-2.jsonl"), `${toolUse("Bash", { command: "npm test" }, "2026-12-15T09:59:00Z")}\n`);
    await writeFile(join(dir, "summaries.jsonl"), "{}\n");
    const old = new Date("2020-01-01T00:00:00Z");
    await utimes(join(dir, "implement-1.jsonl"), old, old);
    await utimes(join(dir, "summaries.jsonl"), new Date(), new Date());

    const session = await readLatestSession(dir);
    expect(session).toMatchObject({ phase: "test-fix", iteration: 2, actions: [{ tool: "Bash", detail: "npm test" }] });
  });

  it("dossier absent : aucune session", async () => {
    expect(await readLatestSession(join(tmpdir(), "ss-absent-xyz"))).toBeNull();
  });
});
