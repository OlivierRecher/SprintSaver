import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadConfig } from "../config/load.js";
import { paths } from "../config/paths.js";
import { runAgentSmokeTest } from "../app.js";
import type { Config, ProjectConfig } from "../config/schema.js";
import type { TokenProvider } from "../forge/auth.js";
import { forgeCli, forgeToken, type ForgeCli } from "../forge/connect.js";
import { createForgeDiscovery, type ForgeDiscovery } from "../forge/discovery.js";
import { forgeTerms } from "../domain/forge-terms.js";
import { InvalidTokenError, type ProjectAccessCheck } from "../gitlab/discovery.js";
import { GITHUB_REQUIRED_SCOPE, GITHUB_WORKFLOW_SCOPE } from "../github/discovery.js";
import { errorMessage } from "../engine/util.js";
import { resolveClaudeExecutable } from "../agent/claude-path.js";
import { resolveHome } from "../git/gitops.js";
import { existsSync } from "node:fs";
import { loadPlugins, type PluginSet } from "../plugins/registry.js";
import { listSkillOverrides, type SkillOverride } from "../plugins/user-skills.js";
import { homedir } from "node:os";

const exec = promisify(execFile);

type Level = "ok" | "warn" | "fail";
const ICON: Record<Level, string> = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]" };

/** "git version 2.43.0" → [2, 43]. */
export function parseGitVersion(v: string): [number, number] | null {
  const m = /(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

async function version(cmd: string): Promise<string> {
  const { stdout } = await exec(cmd, ["--version"], { timeout: 30_000 });
  return stdout.trim().split("\n")[0] ?? "";
}

export interface DoctorLine {
  level: Level;
  msg: string;
}

/**
 * Contrôle de la connexion à la forge, qui est celle de glab ou de gh (ADR, amendements 1, 2 et 12).
 * - CLI connectée à l'hôte configuré (sinon rien d'autre n'est vérifié).
 * - Utilisateur : un jeton personnel doit appartenir à l'utilisateur de la config ; un jeton sans utilisateur (jeton
 *   de projet GitLab, GitHub App) n'est pas comparé, puisque `forge.username` désigne l'humain à qui les MR sont
 *   assignées.
 * - Chaque projet suivi : accessible avec cette connexion, avec les scopes nécessaires (GitLab : `api` ; GitHub :
 *   `repo`, et `workflow` conseillé) et, sur GitHub, le droit de pousser.
 */
export async function checkForgeConnection(
  config: Config,
  token: TokenProvider = forgeToken(config.forge),
  makeDiscovery: (token: TokenProvider) => ForgeDiscovery = (t) => createForgeDiscovery(config.forge.kind, config.forge.url, t),
): Promise<DoctorLine[]> {
  const cli = forgeCli(config.forge.kind);
  const terms = forgeTerms(config.forge.kind);
  const lines: DoctorLine[] = [];
  try {
    await token.get();
    lines.push({ level: "ok", msg: `${token.label} : connecté` });
  } catch (err) {
    lines.push({ level: "fail", msg: errorMessage(err) });
    return lines;
  }
  const forge = makeDiscovery(token);
  const { username, userId } = config.forge;

  try {
    const id = await forge.identity();
    if (id.kind === "project") {
      const what = cli.kind === "github" ? "un jeton sans utilisateur (GitHub App)" : "un jeton de projet (bot)";
      lines.push({
        level: "ok",
        msg: `${cli.name} utilise ${what} : utilisateur non comparé, ${terms.mr} assignées à @${username}`,
      });
    } else if (id.user.username !== username || id.user.id !== userId) {
      lines.push({
        level: "warn",
        msg: `${cli.name} est connecté en tant que ${id.user.username} (id ${id.user.id}), différent de la config (${username}, id ${userId})`,
      });
    } else {
      lines.push({ level: "ok", msg: `${cli.name} est connecté en tant que @${id.user.username}` });
    }
  } catch (err) {
    lines.push({
      level: "fail",
      msg: err instanceof InvalidTokenError ? err.message : `${cli.forgeName} injoignable : ${errorMessage(err)}`,
    });
    return lines;
  }

  for (const p of config.projects) {
    try {
      lines.push(projectAccessLine(cli, p, await forge.checkAccess(p.id)));
    } catch (err) {
      lines.push({ level: "fail", msg: `${p.name} : ${cli.forgeName} injoignable : ${errorMessage(err)}` });
    }
  }
  return lines;
}

function projectAccessLine(cli: ForgeCli, p: Pick<ProjectConfig, "name" | "path">, check: ProjectAccessCheck): DoctorLine {
  if (!check.accessible) {
    return {
      level: "fail",
      msg: `${p.name} : ${cli.kind === "github" ? "dépôt" : "projet"} ${p.path} inaccessible avec la connexion ${cli.name} (HTTP ${check.status ?? "?"})`,
    };
  }
  const scopes = check.scopes;
  if (cli.kind === "gitlab") {
    if (scopes && !scopes.includes("api")) {
      return { level: "fail", msg: `${p.name} : le jeton glab n'a pas le scope « api » (scopes : ${scopes.join(", ") || "aucun"})` };
    }
    if (!scopes) return { level: "warn", msg: `${p.name} : projet accessible, scope « api » non vérifiable (connexion OAuth ?)` };
    return { level: "ok", msg: `${p.name} : projet accessible, scope « api » présent` };
  }
  if (check.canPush === false) {
    return { level: "fail", msg: `${p.name} : le compte gh ne peut pas pousser sur ${p.path} (droit d'écriture requis)` };
  }
  if (scopes && !scopes.includes(GITHUB_REQUIRED_SCOPE)) {
    return {
      level: "fail",
      msg: `${p.name} : le jeton gh n'a pas le scope « repo » (scopes : ${scopes.join(", ") || "aucun"}). Lance \`gh auth refresh -s repo\`.`,
    };
  }
  if (scopes && !scopes.includes(GITHUB_WORKFLOW_SCOPE)) {
    return {
      level: "warn",
      msg: `${p.name} : dépôt accessible, scope « workflow » absent : une modification de .github/workflows/ ne pourra pas être poussée (\`gh auth refresh -s workflow\`)`,
    };
  }
  if (!scopes) {
    return {
      level: "warn",
      msg: `${p.name} : dépôt accessible, scopes non vérifiables (jeton à grain fin ?) : il faut Contents, Issues, Pull requests, Actions et Workflows en écriture`,
    };
  }
  return { level: "ok", msg: `${p.name} : dépôt accessible, scopes « repo » et « workflow » présents` };
}

/** Manifeste d'hôte natif installé par Claude Code pour l'extension Claude in Chrome. */
const CHROME_NATIVE_HOST = "com.anthropic.claude_code_browser_extension.json";

/** Dossiers d'hôtes natifs des navigateurs Chromium (macOS, puis Linux). */
export function chromeNativeHostDirs(home: string): string[] {
  return [
    join(home, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts"),
    join(home, "Library", "Application Support", "Chromium", "NativeMessagingHosts"),
    join(home, "Library", "Application Support", "BraveSoftware", "Brave-Browser", "NativeMessagingHosts"),
    join(home, "Library", "Application Support", "Microsoft Edge", "NativeMessagingHosts"),
    join(home, ".config", "google-chrome", "NativeMessagingHosts"),
    join(home, ".config", "chromium", "NativeMessagingHosts"),
  ];
}

/**
 * Claude in Chrome (ADR, amendement 4) : l'extension a-t-elle été reliée à Claude Code sur ce poste ? Sans elle,
 * les phases concernées se rabattent sur les outils headless : c'est un avertissement, pas un échec.
 */
export function checkClaudeInChrome(
  config: Pick<Config, "chrome">,
  home: string = homedir(),
  exists: (path: string) => boolean = existsSync,
): DoctorLine {
  if (!config.chrome.enabled || config.chrome.phases.length === 0) {
    return { level: "ok", msg: "Claude in Chrome désactivé (chrome.enabled)" };
  }
  const phases = config.chrome.phases.join(", ");
  if (chromeNativeHostDirs(home).some((d) => exists(join(d, CHROME_NATIVE_HOST)))) {
    return { level: "ok", msg: `Claude in Chrome : extension reliée à Claude Code, utilisée par ${phases} (Chrome doit être ouvert)` };
  }
  return {
    level: "warn",
    msg: `Claude in Chrome : extension non détectée, ${phases} se passeront du navigateur piloté. Installe l'extension Claude in Chrome puis lance \`claude --chrome\` une fois.`,
  };
}

/** Plugins et skills personnalisés (ADR, amendement 9) : un plugin écarté ou une copie dépassée est un avertissement. */
export function checkCustomizations(set: PluginSet, overrides: SkillOverride[]): DoctorLine[] {
  const lines: DoctorLine[] = [];
  if (set.plugins.length > 0) lines.push({ level: "ok", msg: `plugins actifs : ${set.plugins.map((p) => p.id).join(", ")}` });
  for (const e of set.errors) lines.push({ level: "warn", msg: `plugin « ${e.entry} » écarté : ${e.message}` });
  for (const o of overrides.filter((x) => x.outdated)) {
    lines.push({
      level: "warn",
      msg: `skill ${o.rel} (${o.layer}) : l'original de SprintSaver a changé depuis la copie, compare-les et reporte ce qui t'intéresse`,
    });
  }
  return lines;
}

export async function doctorCommand(opts: { smoke?: boolean } = {}): Promise<void> {
  let failed = false;
  const report = (level: Level, msg: string) => {
    if (level === "fail") failed = true;
    console.log(`${ICON[level]} ${msg}`);
  };

  // 1. Config (une ConfigError remonte jusqu'à index.ts, qui l'affiche proprement).
  const config = await loadConfig();
  report(
    "ok",
    `config valide (${paths.config()}), ${config.projects.length} projet(s) : ${config.projects.map((p) => p.name).join(", ") || "aucun"}`,
  );

  // 2. git
  try {
    const v = await version("git");
    const parsed = parseGitVersion(v);
    if (parsed && (parsed[0] < 2 || (parsed[0] === 2 && parsed[1] < 30))) {
      report("fail", `${v} : git ≥ 2.30 requis (push --force-if-includes)`);
    } else {
      report("ok", v);
    }
  } catch (err) {
    report("fail", `git introuvable : ${errorMessage(err)}`);
  }

  // 3. CLI de la forge (glab ou gh), puis connexion et projets
  const cli = forgeCli(config.forge.kind);
  const cliVersion = await cli.version();
  if (!cliVersion) {
    report(
      "fail",
      `${cli.name} introuvable : installe la CLI ${cli.forgeName} (\`${cli.install}\`), puis \`${cli.name} ${cli.loginArgs(cli.host(config.forge.url)).join(" ")}\``,
    );
  } else {
    report("ok", cliVersion);
    for (const line of await checkForgeConnection(config)) report(line.level, line.msg);
  }

  // 4. Claude Code
  try {
    const bin = resolveClaudeExecutable();
    report("ok", `claude ${await version(bin)} (${bin})`);
  } catch (err) {
    report("fail", `CLI claude introuvable (installez Claude Code et connectez-vous) : ${errorMessage(err)}`);
  }

  // 4a. Claude in Chrome
  const chrome = checkClaudeInChrome(config);
  report(chrome.level, chrome.msg);

  // 4b. Checkouts locaux déclarés
  for (const p of config.projects) {
    if (p.localCheckout && !existsSync(resolveHome(p.localCheckout))) {
      report("warn", `${p.name} : localCheckout introuvable (${p.localCheckout}), les fichiers non versionnés ne seront pas copiés`);
    }
  }

  // 4c. Plugins et skills personnalisés
  const plugins = loadPlugins();
  for (const line of checkCustomizations(plugins, listSkillOverrides(plugins))) report(line.level, line.msg);

  // 5. Pas de clé API (ADR § 2)
  if (process.env.ANTHROPIC_API_KEY) {
    report("warn", "ANTHROPIC_API_KEY est défini : SprintSaver doit utiliser le login Claude Code, retirez cette variable");
  } else {
    report("ok", "ANTHROPIC_API_KEY non défini");
  }

  // 6. Session agent de test
  if (opts.smoke) {
    const dir = await mkdtemp(join(tmpdir(), "sprintsaver-smoke-"));
    try {
      const res = await runAgentSmokeTest(dir);
      report("ok", `session agent de test réussie${res === undefined ? "" : ` : ${typeof res === "string" ? res : JSON.stringify(res)}`}`);
    } catch (err) {
      report("fail", `session agent de test en échec : ${errorMessage(err)}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  if (failed) process.exitCode = 1;
}
