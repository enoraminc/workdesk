import "server-only";
import { config, database } from "./runtime";

/**
 * Checks the configuration and the database role before the first request.
 *
 * Next.js reports an error thrown at this point but keeps listening, and then
 * answers every request with an error. Exiting makes the failure visible to
 * whatever started the server.
 */
export async function startOrExit(): Promise<void> {
  try {
    config();
    await database();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
