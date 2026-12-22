export const E2E_DATABASE = "workdesk_e2e";

/** The administrator's URL for the browser tests' own database. */
export function urlFor(database = E2E_DATABASE): string {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  url.pathname = `/${database}`;
  return url.href;
}
