import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { proxy } from "@/proxy";
import { AppError } from "@/server/errors";
import { handleForm } from "@/server/form";
import { sessionCookie } from "@/server/session-cookie";
import nextConfig from "../../next.config";

const APP = "https://workdesk.example.com";
let origin: string | null = APP;
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers(origin === null ? {} : { origin })),
  cookies: () => Promise.reject(new Error("not used here")),
}));

beforeEach(() => {
  origin = APP;
  vi.stubEnv("APP_ORIGIN", APP);
  vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("base64"));
});

describe("handling a form", () => {
  const Input = z.object({ name: z.string().min(1, "Name is required.") });
  const nothing = () => Promise.resolve();
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };

  it("does no work for a request from another site, or from nowhere", async () => {
    const work = vi.fn(nothing);
    for (const from of ["https://evil.example.com", null]) {
      origin = from;
      expect((await handleForm(form({ name: "x" }), Input, work)).error).toContain("did not come from Workdesk");
    }
    expect(work).not.toHaveBeenCalled();
    origin = APP;
    expect(await handleForm(form({ name: "x" }), Input, work)).toEqual({});
    expect(work).toHaveBeenCalledOnce();
  });

  it("shows expected errors, and hides and logs the others", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = (error: Error) => handleForm(form({ name: "x" }), Input, () => Promise.reject(error));
    expect((await failing(new AppError("conflict", "Taken."))).error).toBe("Taken.");
    expect(log).not.toHaveBeenCalled();
    const { error } = await failing(new Error("connection to 10.0.0.5 failed"));
    expect(error).toContain("Something went wrong");
    expect(error).not.toContain("10.0.0.5");
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("returns what was typed, but never a password or code", async () => {
    const secrets = { password: "p", currentPassword: "c", newPassword: "n", code: "1" };
    const { values, fieldErrors } = await handleForm(form({ name: "", place: "Dock", ...secrets }), Input, nothing);
    expect(fieldErrors).toEqual({ name: "Name is required." });
    expect(values).toEqual({ name: "", place: "Dock" });
  });

  it("answers a tampered request instead of crashing on it", async () => {
    const result = await handleForm([1, 2] as unknown as FormData, Input, nothing);
    expect(result.error).toBe("This form was not sent correctly. Reload the page and try again.");
  });
});

describe("the session cookie", () => {
  it("is locked down on https", () => {
    expect(sessionCookie("active", APP)).toEqual({
      name: "__Host-workdesk-session",
      options: { httpOnly: true, sameSite: "lax", secure: true, path: "/" },
    });
  });

  it("differs only where plain http on localhost requires it", () => {
    expect(sessionCookie("awaiting_code", "http://localhost:3000")).toEqual({
      name: "workdesk-sign-in",
      options: { httpOnly: true, sameSite: "lax", secure: false, path: "/" },
    });
  });
});

describe("the proxy", () => {
  const send = (method: string, from?: string) =>
    proxy(new NextRequest(`${APP}/sign-in`, { method, headers: from ? { origin: from } : {} }));

  it("stops a change from another site", () => {
    expect(send("POST", "https://evil.example.com").status).toBe(403);
    expect(send("POST").status).toBe(403);
    expect(send("POST", APP).status).toBe(200);
  });

  it("sends a strict content security policy with a new nonce each time", () => {
    const [first = "", second = ""] = [send("GET"), send("GET")].map(
      (response) => response.headers.get("content-security-policy") ?? "",
    );
    const script = /script-src 'self' 'nonce-([\w+/=]{20,})' 'strict-dynamic';/;
    expect(first).toMatch(script);
    expect(second).toMatch(script);
    expect(first.match(script)?.[1]).not.toBe(second.match(script)?.[1]);
    expect(first).toContain("default-src 'none'");
    expect(first).not.toContain("unsafe");
  });
});

describe("the fixed response headers", () => {
  it("are all there", async () => {
    const [rule] = (await nextConfig.headers?.()) ?? [];
    expect(Object.fromEntries(rule?.headers.map(({ key, value }) => [key, value]) ?? [])).toEqual({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=()",
      "Strict-Transport-Security": "max-age=31536000",
    });
  });
});
