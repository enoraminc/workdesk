import "server-only";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { Id } from "@/domain/input";
import { findSession, type CurrentUser, type SessionStage } from "./auth/sessions";
import { AppError } from "./errors";
import { getOrganization, type Actor, type Organization } from "./organizations";
import { clientAddress as addressFrom, isAllowedOrigin } from "./request-origin";
import { config, database } from "./runtime";

// Everything that turns a browser request into "who is asking, about which
// organization". Pages and actions start here.

function cookieFor(stage: SessionStage) {
  const secure = config().appOrigin.startsWith("https://");
  const name = stage === "active" ? "workdesk-session" : "workdesk-sign-in";
  // __Host- makes the browser refuse the cookie unless it is Secure, has
  // Path=/ and was set by this exact host.
  return { name: secure ? `__Host-${name}` : name, secure };
}

export async function readToken(stage: SessionStage): Promise<string | undefined> {
  return (await cookies()).get(cookieFor(stage).name)?.value;
}

export async function setToken(stage: SessionStage, token: string): Promise<void> {
  const { name, secure } = cookieFor(stage);
  // No expiry: the server decides how long a session lasts.
  (await cookies()).set(name, token, { httpOnly: true, sameSite: "lax", secure, path: "/" });
}

export async function clearToken(stage: SessionStage): Promise<void> {
  const { name, secure } = cookieFor(stage);
  (await cookies()).set(name, "", { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 0 });
}

/** Looked up once per request, however many components ask. */
export const currentUser = cache(async (): Promise<CurrentUser | undefined> => {
  const token = await readToken("active");
  return token ? findSession(await database(), token, "active") : undefined;
});

export async function requireUser(): Promise<CurrentUser> {
  return (await currentUser()) ?? redirect("/sign-in");
}

/** For pages: anything the user may not see is simply "not found". */
export const requireOrganization = cache(
  async (orgId: string): Promise<{ actor: Actor; organization: Organization; user: CurrentUser }> => {
    const user = await requireUser();
    if (!Id.safeParse(orgId).success) notFound();
    const actor = { userId: user.id, orgId };
    const organization = await orNotFound(getOrganization(await database(), actor));
    return { actor, organization, user };
  },
);

export async function orNotFound<T>(result: Promise<T>): Promise<T> {
  try {
    return await result;
  } catch (error) {
    if (error instanceof AppError && ["not_found", "forbidden"].includes(error.kind)) notFound();
    throw error;
  }
}

/** For actions. Repeats the check in src/proxy.ts, in case that is bypassed. */
export async function assertSameOrigin(): Promise<void> {
  if (!isAllowedOrigin("POST", (await headers()).get("origin"), config().appOrigin)) {
    throw new AppError("forbidden", "This request did not come from Workdesk.");
  }
}

export async function clientAddress(): Promise<string | undefined> {
  return addressFrom((await headers()).get("x-forwarded-for"), config().trustedProxies);
}
