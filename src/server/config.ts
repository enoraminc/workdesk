import { z } from "zod";

export type Config = {
  production: boolean;
  /** Undefined means the embedded local database. Never undefined in production. */
  databaseUrl: string | undefined;
  /** For example https://workdesk.example.com. Mutations from elsewhere are refused. */
  appOrigin: string;
  /** AES-256 key for secrets at rest. */
  encryptionKey: Buffer;
  /** How many proxies in front of the app append to X-Forwarded-For. */
  trustedProxies: number;
};

const Origin = z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).origin === value, {
  message: "must be an origin only, without a path or trailing slash",
});

const Key = z
  .string()
  .transform((value) => Buffer.from(value, "base64"))
  .refine((key) => key.length === 32, { message: "must be 32 bytes, base64 encoded" });

const Shared = {
  TRUSTED_PROXIES: z.coerce.number().int().min(0).max(5).default(0),
};

const Production = z.object({
  ...Shared,
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  APP_ORIGIN: Origin.refine(
    (value) => value.startsWith("https://") || new URL(value).hostname === "localhost",
    { message: "must use https" },
  ),
  ENCRYPTION_KEY: Key,
});

const Development = z.object({
  ...Shared,
  DATABASE_URL: Production.shape.DATABASE_URL.optional(),
  APP_ORIGIN: Origin.optional(),
  ENCRYPTION_KEY: Key.optional(),
});

/**
 * In production every setting is required and there are no fallbacks. A missing
 * or malformed one stops the server; see src/instrumentation.ts.
 */
export function readConfig(
  env: Record<string, string | undefined>,
  localKey: () => Buffer,
): Config {
  const production = env.NODE_ENV === "production";
  // NAME= in an .env file means the same as leaving it out.
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const parsed = (production ? Production : Development).safeParse(given);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      return `  ${name}: ${given[name] ? issue.message : "required, see .env.example"}`;
    });
    // Names and reasons only. Never print the values.
    throw new Error(`Invalid configuration:\n${problems.join("\n")}`);
  }
  return {
    production,
    databaseUrl: parsed.data.DATABASE_URL,
    appOrigin: parsed.data.APP_ORIGIN ?? localOrigin(env),
    encryptionKey: parsed.data.ENCRYPTION_KEY ?? localKey(),
    trustedProxies: parsed.data.TRUSTED_PROXIES,
  };
}

/** Where `npm run dev` serves the app. Next.js sets PORT to the port it got. */
export function localOrigin(env: Record<string, string | undefined>): string {
  return `http://localhost:${env.PORT || "3000"}`;
}
