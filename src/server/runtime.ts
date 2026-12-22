import "server-only";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readConfig, type Config } from "./config";
import type { Database } from "./db/database";
import { connectPostgres } from "./db/postgres";

// Kept on globalThis so that hot reload in development does not open the local
// database twice.
const shared = globalThis as typeof globalThis & {
  workdesk?: { config?: Config; database?: Promise<Database> };
};
const state = (shared.workdesk ??= {});

export function config(): Config {
  return (state.config ??= readConfig(process.env, localEncryptionKey));
}

export function database(): Promise<Database> {
  if (!state.database) {
    const opening = openDatabase(config());
    // Let the next request try again if this attempt fails.
    opening.catch(() => delete state.database);
    state.database = opening;
  }
  return state.database;
}

async function openDatabase({ databaseUrl, production }: Config): Promise<Database> {
  if (databaseUrl) return connectPostgres(databaseUrl);
  if (production) throw new Error("DATABASE_URL is required in production");
  const { openLocalDatabase } = await import("./db/local");
  return openLocalDatabase(process.env.LOCAL_DATABASE || localPath("database"));
}

/** A random key per checkout, so that not even development has a shared default. */
function localEncryptionKey(): Buffer {
  const file = localPath("encryption-key");
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
  }
  return Buffer.from(readFileSync(file, "utf8"), "base64");
}

function localPath(name: string): string {
  return path.join(/* turbopackIgnore: true */ process.cwd(), ".data", name);
}
