import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toolRoot } from "./config/paths.js";

/** Version de SprintSaver (package.json). */
export function toolVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(toolRoot(), "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}
