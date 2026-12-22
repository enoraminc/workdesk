import type { SessionStage } from "./auth/sessions";

/**
 * The cookie for one stage of signing in. The __Host- prefix makes the browser
 * refuse it unless it is Secure, has Path=/ and was set by this exact host.
 * It has no expiry: the server decides how long a session lasts.
 */
export function sessionCookie(stage: SessionStage, appOrigin: string) {
  const secure = appOrigin.startsWith("https://");
  const name = stage === "active" ? "workdesk-session" : "workdesk-sign-in";
  return {
    name: secure ? `__Host-${name}` : name,
    options: { httpOnly: true, sameSite: "lax", secure, path: "/" } as const,
  };
}
