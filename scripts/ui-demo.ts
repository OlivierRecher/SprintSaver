/**
 * Interface de suivi sur des données de démonstration (synthétiques), sans GitLab ni Claude : pour essayer
 * l'interface, la mettre au point et faire les captures du README.
 *
 *   npm run ui:demo                 # http://127.0.0.1:7421/
 *   npm run ui:demo -- --port 8000
 *   npm run ui:demo -- --no-open
 *
 * Les actions sont simulées : le commentaire est affiché dans le terminal, puis « lu par watch » au bout de 5 s.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const portArg = argv.indexOf("--port");
const port = portArg >= 0 ? Number(argv[portArg + 1]) : 7421;
const root = mkdtempSync(join(tmpdir(), "sprintsaver-ui-demo-"));
process.env.SPRINTSAVER_HOME = root;

// Imports après SPRINTSAVER_HOME pour que les chemins pointent vers le dossier de démonstration.
const { ConfigSchema } = await import("../src/config/schema.js");
const { paths, toolRoot } = await import("../src/config/paths.js");
const { createStateStore } = await import("../src/state/store.js");
const { createRunRecorder } = await import("../src/state/runs.js");
const { createCommandStore } = await import("../src/state/commands.js");
const { newTicketState } = await import("../src/state/store.js");
const { createDashboard } = await import("../src/ui/dashboard.js");
const { createQueueSource } = await import("../src/ui/queue-source.js");
const { createUiServer } = await import("../src/ui/server.js");
const { readLatestSession } = await import("../src/ui/session.js");
type GitLabApi = import("../src/contracts.js").GitLabApi;
type TicketState = import("../src/contracts.js").TicketState;
type PhaseSummary = import("../src/contracts.js").PhaseSummary;

const now = Date.now();
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const GITLAB = "https://gitlab.example.com";

const project = (name: string, id: number) => ({
  name,
  id,
  path: `acme/${name}`,
  httpUrl: `${GITLAB}/acme/${name}.git`,
  status: {
    inProgress: { kind: "label", name: "sprintsaver::en-cours" },
    inReview: { kind: "label", name: "sprintsaver::en-review" },
    blocked: { kind: "label", name: "sprintsaver::bloque" },
  },
});
const config = ConfigSchema.parse({
  gitlab: { url: GITLAB, username: "camille", userId: 7 },
  projects: [project("boutique", 101), project("facturation", 102), project("app-mobile", 103)],
});

const store = createStateStore();
/** Écrit l'état tel quel : `store.save` daterait chaque ticket de maintenant. */
function put(state: TicketState): void {
  mkdirSync(paths.stateDir(), { recursive: true });
  writeFileSync(paths.stateFile(state.key), `${JSON.stringify(state, null, 2)}\n`);
}
const TEST_NAMES = [
  "écrit les 18 colonnes dans l'ordre de l'arrêté",
  "formate les montants avec une virgule décimale",
  "trie par date puis par numéro de pièce",
  "équilibre débit et crédit de chaque écriture",
  "nomme le fichier d'après le SIREN et la clôture",
  "rattache le panier anonyme au compte",
  "restaure le panier après reconnexion",
  "fusionne deux lignes du même article",
  "signale un article retiré du catalogue",
];
const testsOf = (n: number, area: string) =>
  Array.from({ length: n }, (_, i) => ({
    name: (area.startsWith("export") ? TEST_NAMES[i % 5] : TEST_NAMES[5 + (i % 4)]) ?? `cas ${i + 1}`,
    file: `tests/${area}.test.ts`,
    change: "added" as const,
    criteria: [i % 4],
    explanation: "",
  }));
const recorder = createRunRecorder();
const commandStore = createCommandStore();

/** Critères d'acceptation de démonstration ; les derniers au-delà de `testable` relèvent d'une validation humaine. */
const FEC = [
  "L'export produit un fichier FEC de 18 colonnes séparées par des tabulations",
  "Les montants sont au format `1234,56`, sans séparateur de milliers",
  "Les écritures sont triées par date comptable puis par numéro de pièce",
  "La somme des débits égale la somme des crédits pour chaque écriture",
  "Le nom du fichier suit `<SIREN>FEC<date de clôture>.txt`",
  "Le cabinet comptable valide un export réel",
];
const CART = [
  "Le panier d'un visiteur est rattaché à son compte à la connexion",
  "Les articles du panier sont toujours là après déconnexion puis reconnexion",
  "Deux lignes du même article fusionnent et leurs quantités s'additionnent",
  "Un article retiré du catalogue est signalé au lieu d'être supprimé en silence",
  "Le parcours est agréable sur mobile",
];
const criteria = (texts: string[], testable = texts.length) =>
  texts.map((text, i) => ({
    index: i,
    text,
    checkedInitially: false,
    testable: i < testable,
    ...(i >= testable ? { reason: "validation humaine" } : {}),
  }));
const generic = (n: number) => Array.from({ length: n }, (_, i) => `Critère d'acceptation ${i + 1}`);
const analysis = (texts: string[] | number, testable?: number) => {
  const list = typeof texts === "number" ? generic(texts) : texts;
  return {
    type: "feature" as const,
    typeSource: "labels" as const,
    summary: "",
    plan: [
      "Ajouter un module d'export dédié, appelé par la commande existante",
      "Écrire une ligne par écriture, en respectant l'ordre des colonnes de l'arrêté",
      "Arrondir chaque ligne au centime avant de vérifier l'équilibre",
    ],
    criteria: criteria(list, testable ?? list.length),
    precedents: [],
    assumptions: ["Les montants sont stockés en centimes dans la base"],
    blockingQuestions: [],
  };
};

function ticket(name: string, id: number, iid: number, title: string, over: Partial<TicketState>): TicketState {
  return newTicketState({
    key: `${name}-${iid}`,
    projectName: name,
    projectId: id,
    iid,
    title,
    webUrl: `${GITLAB}/acme/${name}/-/issues/${iid}`,
    branch: `sprintsaver/${iid}-${title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 32)
      .replace(/-+$/, "")}`,
    worktreePath: join(root, "worktrees", `${name}-${iid}`),
    ...over,
  });
}

async function sessions(key: string, list: [PhaseSummary["phase"], number, number, string, number?][], startMinutesAgo: number) {
  let t = now - startMinutesAgo * 60_000;
  for (const [phase, iteration, minutes, fact, costUsd] of list) {
    const durationMs = Math.round(minutes * 60_000);
    await recorder.recordPhase({
      ticketKey: key,
      phase,
      iteration,
      startedAt: new Date(t).toISOString(),
      durationMs,
      outcome: "ok",
      ...(costUsd !== undefined ? { costUsd, numTurns: Math.max(4, Math.round(minutes * 3)) } : {}),
      facts: [fact],
    });
    t += durationMs + 20_000;
  }
}

// --- En cours : boutique#142, boucle tests/correction, 2e essai ---------------------------------------
put(
  ticket("boutique", 101, 142, "Panier : conserver les articles après reconnexion", {
    phase: "implemented",
    startedAt: at(52),
    updatedAt: at(2.3),
    tests: testsOf(4, "cart/session"),
    activeMs: 38 * 60_000,
    counters: { testFix: 2, review: 0, ci: 0 },
    analysis: analysis(CART, 4),
  }),
);
await sessions(
  "boutique-142",
  [
    ["analyse", 1, 1.87, "type feature (source labels)", 0.62],
    ["write-tests", 1, 3.23, "6 test(s) déclaré(s)", 0.94],
    ["implement", 1, 6.67, "4 fichier(s) modifié(s)", 1.21],
    ["tests-local", 1, 0.9, "2 test(s) en échec"],
    ["test-fix", 1, 2.4, "session restaurée à la reconnexion", 0.64],
  ],
  50,
);
const wt = join(root, "worktrees", "boutique-142");
const tool = (name: string, input: Record<string, unknown>, minutesAgo: number) =>
  JSON.stringify({ type: "assistant", timestamp: at(minutesAgo), message: { content: [{ type: "tool_use", name, input }] } });
mkdirSync(paths.run("boutique-142"), { recursive: true });
writeFileSync(
  join(paths.run("boutique-142"), "test-fix-2.jsonl"),
  `${[
    JSON.stringify({ type: "sprintsaver_session_start", at: at(2.2), phase: "test-fix", iteration: 2 }),
    JSON.stringify({ type: "system", subtype: "init", cwd: wt }),
    tool("Read", { file_path: `${wt}/tests/cart/session.test.ts` }, 1.9),
    tool("Grep", { pattern: "restoreCart" }, 1.6),
    tool("Edit", { file_path: `${wt}/src/cart/session.ts` }, 0.9),
    tool("Bash", { command: "npm test -- cart", description: "npm test -- cart" }, 0.3),
  ].join("\n")}\n`,
);

// --- À débloquer ------------------------------------------------------------------------------------
put(
  ticket("facturation", 102, 87, "Export comptable au format FEC", {
    phase: "blocked",
    phaseBeforeBlock: "tests_green",
    startedAt: at(190),
    updatedAt: at(6),
    tests: testsOf(5, "export/fec"),
    activeMs: 71 * 60_000,
    counters: { testFix: 1, review: 3, ci: 0 },
    mrIid: 98,
    mrUrl: `${GITLAB}/acme/facturation/-/merge_requests/98`,
    analysis: analysis(FEC, 5),
    blockedReason:
      "plafond de review atteint (3/3) : 1 finding bloquant restant\nArrondi des montants en centimes : `round()` est appliqué avant la somme des lignes, l'écart peut atteindre 1 centime par écriture.",
    blockedAt: at(6),
  }),
);
await sessions(
  "facturation-87",
  [
    ["analyse", 1, 2.5, "type feature (source labels)", 0.71],
    ["write-tests", 1, 4.1, "9 test(s) déclaré(s)", 1.1],
    ["implement", 1, 11.2, "7 fichier(s) modifié(s)", 2.3],
    ["review", 1, 5.4, "2 finding(s) bloquant(s)", 1.4],
    ["review-fix", 1, 4.2, "arrondi corrigé", 0.9],
    ["review", 2, 4.9, "1 finding(s) bloquant(s)", 1.2],
    ["review-fix", 2, 3.6, "arrondi déplacé", 0.8],
    ["review", 3, 4.4, "1 finding(s) bloquant(s)", 1.1],
  ],
  180,
);
put(
  ticket("boutique", 101, 151, "Codes promo cumulables", {
    phase: "analysed",
    startedAt: at(31),
    updatedAt: at(25),
    activeMs: 4 * 60_000,
    pause: { reason: "plan" },
    options: { plan: true },
    analysis: analysis(4),
  }),
);
await sessions("boutique-151", [["analyse", 1, 2.9, "plan en 5 étapes", 0.83]], 30);

// --- Livrés -----------------------------------------------------------------------------------------
const delivered = async (
  name: string,
  id: number,
  iid: number,
  title: string,
  mr: number,
  minutes: number,
  ago: number,
  proofs: number,
  total: number,
) => {
  const key = `${name}-${iid}`;
  put(
    ticket(name, id, iid, title, {
      phase: "finalized",
      startedAt: at(ago + minutes + 20),
      updatedAt: at(ago),
      tests: testsOf(total + 1, name),
      activeMs: minutes * 60_000,
      mrIid: mr,
      mrUrl: `${GITLAB}/acme/${name}/-/merge_requests/${mr}`,
      analysis: analysis(total, proofs),
      proofs: Array.from({ length: proofs }, (_, i) => ({ index: i, proven: true, tests: [], reason: "" })),
    }),
  );
  await sessions(
    key,
    [
      ["analyse", 1, minutes * 0.06, "analyse", minutes * 0.011],
      ["write-tests", 1, minutes * 0.12, "tests", minutes * 0.017],
      ["implement", 1, minutes * 0.3, "code", minutes * 0.029],
      ["review", 1, minutes * 0.18, "0 finding bloquant", minutes * 0.016],
      ["ci", 1, minutes * 0.22, "pipeline vert"],
      ["mr-writeup", 1, minutes * 0.05, "MR rédigée", minutes * 0.005],
    ],
    ago + minutes + 10,
  );
};
await delivered("boutique", 101, 139, "Recherche : tolérer les accents", 212, 52, 95, 6, 6);
await delivered("facturation", 102, 84, "Avoirs partiels", 97, 94, 26 * 60, 5, 6);
await delivered("app-mobile", 103, 29, "Écran de connexion : mode sombre", 61, 41, 2 * 24 * 60, 3, 3);

// --- File : app-mobile#33 passé en tête -------------------------------------------------------------
await commandStore.save("app-mobile-33", { priority: now - 3 * 60_000 });
const queued = [
  { project: config.projects[2], iid: 33, title: "Notifications push : regrouper par commande", labeledAt: at(40) },
  { project: config.projects[0], iid: 156, title: "Fiche produit : afficher le délai de livraison", labeledAt: at(120) },
  { project: config.projects[1], iid: 91, title: "Relances : modèle d'email en anglais", labeledAt: at(300) },
];

// --- GitLab simulé : la file, le compte, et les commentaires postés ---------------------------------
let noteId = 5000;
const gitlab = new Proxy(
  {
    async listQueuedIssues() {
      return queued;
    },
    async currentUser() {
      return { id: 7, username: "camille", name: "Camille" };
    },
    async postNote(_projectId: number, iid: number, body: string) {
      const id = ++noteId;
      const key = `${config.projects.find((p) => p.id === _projectId)?.name}-${iid}`;
      console.log(`\n[démo] commentaire posté sur ${key} :\n${body}\n`);
      setTimeout(() => {
        void commandStore.load(key).then((r) => commandStore.save(key, { ...r, cursor: id }));
      }, 5000);
      return id;
    },
  } as Partial<GitLabApi>,
  {
    get(target, prop) {
      const value = (target as Record<string | symbol, unknown>)[prop];
      if (value !== undefined || typeof prop !== "string" || prop === "then") return value;
      return async () => {
        throw new Error(`GitLab simulé : ${prop} non disponible dans la démo`);
      };
    },
  },
) as GitLabApi;

// Le « watch » de la démo est ce processus : le verrou le désigne.
writeFileSync(join(root, "sprintsaver.lock"), `${JSON.stringify({ pid: process.pid, startedAt: at(168), command: "watch" })}\n`);
const { lockHolder } = await import("../src/state/lock.js");

const token = "demo";
const dashboard = createDashboard({
  config,
  store,
  recorder,
  commandStore,
  gitlab,
  queue: createQueueSource({ config, gitlab, ttlMs: 60_000 }),
  lock: () => lockHolder(),
  session: (key) => readLatestSession(paths.run(key)),
  retro: async () => null,
  actionsStatus: async () => ({ enabled: true, username: "camille" }),
  token,
});
const server = createUiServer({ handlers: dashboard, assetsDir: join(toolRoot(), "ui"), token });
server.listen(port, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Démo de l'interface de suivi : ${url}  (données synthétiques dans ${root})`);
  if (!argv.includes("--no-open") && process.platform === "darwin") {
    void import("node:child_process").then(({ spawn }) => spawn("open", [url], { stdio: "ignore", detached: true }).unref());
  }
});
