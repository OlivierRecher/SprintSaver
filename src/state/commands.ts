/** Suivi des commandes `/saver` lues : un fichier JSON pour tous les tickets, écriture atomique. */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { paths } from "../config/paths.js";
import type { CommandRecord, CommandStore } from "../contracts.js";
import { log } from "../log.js";

export function createCommandStore(file = join(paths.home(), "commands.json")): CommandStore {
  async function read(): Promise<Record<string, CommandRecord>> {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw err;
    }
    try {
      const data: unknown = JSON.parse(raw);
      if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, CommandRecord>;
    } catch (err) {
      // Fichier abîmé : mieux vaut relire des commentaires déjà traités que bloquer les commandes.
      log.warn({ err, file }, "Fichier des commandes illisible : il est recréé");
    }
    return {};
  }

  return {
    async load(key) {
      return (await read())[key] ?? {};
    },
    async save(key, record) {
      const all = await read();
      const empty = Object.keys(record).length === 0;
      if (empty) delete all[key];
      else all[key] = record;
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(tmp, JSON.stringify(all, null, 2), "utf8");
      await rename(tmp, file);
    },
    all: read,
  };
}
