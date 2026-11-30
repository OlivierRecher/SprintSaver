import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TicketEvent } from "../../src/contracts.js";
import { createExtensions } from "../../src/plugins/extensions.js";
import { loadPlugins } from "../../src/plugins/registry.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sprintsaver-ext-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const event: TicketEvent = {
  event: "ticket.delivered",
  project: "demo",
  iid: 12,
  title: "Total",
  issueUrl: "https://g/1",
  branch: "sprintsaver/12-total",
  mrUrl: "https://g/mr/5",
};

function setWith(events: string): ReturnType<typeof loadPlugins> {
  const dir = join(root, "plugins", "acme");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sprintsaver-plugin.yaml"), `id: acme\nevents:\n${events}`);
  return loadPlugins({ pluginsDir: join(root, "plugins"), toolSkillsDir: "/s", userSkillsDir: join(root, "skills") });
}

describe("événements des plugins", () => {
  it("la commande reçoit l'événement en JSON sur l'entrée standard, dans le dossier du plugin", async () => {
    const set = setWith('  - on: ticket.delivered\n    run: cat > recu.json; echo "$SPRINTSAVER_EVENT" > nom.txt');
    await createExtensions(set).emit(event);
    const dir = join(root, "plugins", "acme");
    expect(JSON.parse(readFileSync(join(dir, "recu.json"), "utf8"))).toEqual(event);
    expect(readFileSync(join(dir, "nom.txt"), "utf8").trim()).toBe("ticket.delivered");
  });

  it("une commande en échec ne lève pas et n'empêche pas les suivantes", async () => {
    const set = setWith("  - on: ticket.delivered\n    run: exit 3\n  - on: ticket.delivered\n    run: touch suivante");
    await expect(createExtensions(set).emit(event)).resolves.toBeUndefined();
    expect(() => readFileSync(join(root, "plugins", "acme", "suivante"))).not.toThrow();
  });

  it("seules les commandes abonnées à l'événement sont lancées", async () => {
    const calls: string[] = [];
    const set = setWith("  - on: ticket.blocked\n    run: a\n  - on: ticket.delivered\n    run: b");
    await createExtensions(set, async (hook) => {
      calls.push(hook.run);
    }).emit(event);
    expect(calls).toEqual(["b"]);
  });
});
