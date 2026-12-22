import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readConfig } from "@/server/config";
import { clientAddress, isAllowedOrigin } from "@/server/request-origin";

const localKey = () => randomBytes(32);

describe("production configuration", () => {
  const complete = {
    NODE_ENV: "production",
    DATABASE_URL: "postgres://workdesk_app:pw@db.example.com/workdesk",
    APP_ORIGIN: "https://workdesk.example.com",
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const read = (change: Record<string, string | undefined>) => () => readConfig({ ...complete, ...change }, localKey);

  it("is accepted when complete", () => {
    expect(read({})().production).toBe(true);
  });

  it.each(["DATABASE_URL", "APP_ORIGIN", "ENCRYPTION_KEY"])("has no fallback for %s", (name) => {
    expect(read({ [name]: undefined })).toThrow(name);
    expect(read({ [name]: "" })).toThrow(name);
  });

  it("says what to do about a missing setting", () => {
    expect(read({ DATABASE_URL: undefined })).toThrow("DATABASE_URL: required, see .env.example");
  });

  it("refuses a short key, plain http and an origin with a path", () => {
    expect(read({ ENCRYPTION_KEY: "c2hvcnQ=" })).toThrow("32 bytes");
    expect(read({ APP_ORIGIN: "http://workdesk.example.com" })).toThrow("https");
    expect(read({ APP_ORIGIN: "https://workdesk.example.com/app" })).toThrow("origin only");
  });

  it("does not print the values it rejects", () => {
    expect(read({ ENCRYPTION_KEY: "c2hvcnQ=" })).not.toThrow("c2hvcnQ=");
  });
});

describe("local configuration", () => {
  it("needs nothing", () => {
    const config = readConfig({ NODE_ENV: "development", PORT: "3100" }, localKey);
    expect(config).toMatchObject({ databaseUrl: undefined, appOrigin: "http://localhost:3100", trustedProxies: 0 });
  });

  it("accepts a copy of .env.example with nothing filled in", () => {
    const blank = { DATABASE_URL: "", APP_ORIGIN: "", ENCRYPTION_KEY: "", TRUSTED_PROXIES: "0" };
    expect(readConfig({ NODE_ENV: "development", ...blank }, localKey).databaseUrl).toBeUndefined();
  });
});

describe("the origin check", () => {
  const app = "https://workdesk.example.com";

  it("lets every site read, and only the app itself change something", () => {
    expect(isAllowedOrigin("GET", null, app)).toBe(true);
    expect(isAllowedOrigin("POST", app, app)).toBe(true);
    for (const origin of [null, "null", "", "https://evil.example.com", `${app}.evil.example`, "http://workdesk.example.com"]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect([method, origin, isAllowedOrigin(method, origin, app)]).toEqual([method, origin, false]);
      }
    }
  });
});

describe("the client address", () => {
  it("is what the trusted proxy saw, not what the client claims", () => {
    expect(clientAddress("6.6.6.6, 203.0.113.7", 1)).toBe("203.0.113.7");
    expect(clientAddress("6.6.6.6, 203.0.113.7, 10.0.0.2", 2)).toBe("203.0.113.7");
    expect(clientAddress("6.6.6.6", 0)).toBeUndefined();
    expect(clientAddress(null, 1)).toBeUndefined();
  });
});
