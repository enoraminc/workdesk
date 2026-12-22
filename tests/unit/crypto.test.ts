import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyAgainstNothing, verifyPassword } from "@/server/auth/password";
import { seal, unseal } from "@/server/auth/secret-box";
import { matchTotp, otpauthUri, stepAt, toBase32, totpCode } from "@/server/auth/totp";

describe("TOTP", () => {
  // RFC 6238, appendix B. Each algorithm uses a seed of its own length.
  const seed = (length: number) => Buffer.from("1234567890".repeat(7).slice(0, length));
  const vectors: [seconds: number, sha1: string, sha256: string, sha512: string][] = [
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ];

  it.each(vectors)("matches the RFC 6238 vectors at %i seconds", (seconds, sha1, sha256, sha512) => {
    const step = stepAt(new Date(seconds * 1000));
    expect(totpCode(seed(20), step, { digits: 8, algorithm: "sha1" })).toBe(sha1);
    expect(totpCode(seed(32), step, { digits: 8, algorithm: "sha256" })).toBe(sha256);
    expect(totpCode(seed(64), step, { digits: 8, algorithm: "sha512" })).toBe(sha512);
  });

  it("accepts one step of drift, and nothing used, older or malformed", () => {
    const secret = seed(20);
    const now = new Date("2030-01-01T00:00:10Z");
    const step = stepAt(now);
    const match = (code: string, lastUsedStep = 0) => matchTotp(secret, code, { now, lastUsedStep });
    for (const drift of [-1, 0, 1]) expect(match(totpCode(secret, step + drift))).toBe(step + drift);
    for (const drift of [-2, 2]) expect(match(totpCode(secret, step + drift))).toBeUndefined();
    expect(match(totpCode(secret, step), step)).toBeUndefined();
    expect(match("12345")).toBeUndefined();
    expect(match("12345a")).toBeUndefined();
  });

  it("writes secrets the way authenticator apps read them", () => {
    // RFC 4648, section 10, without padding.
    const words = ["f", "fo", "foo", "foob", "fooba", "foobar"];
    expect(words.map((word) => toBase32(Buffer.from(word)))).toEqual([
      "MY", "MZXQ", "MZXW6", "MZXW6YQ", "MZXW6YTB", "MZXW6YTBOI",
    ]);
    expect(otpauthUri(Buffer.from("foobar"), "a+b@example.com")).toBe(
      "otpauth://totp/Workdesk:a%2Bb%40example.com?secret=MZXW6YTBOI&issuer=Workdesk",
    );
  });
});

describe("password hashing", () => {
  it("accepts the right password and nothing else", async () => {
    const stored = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("correct horse batterz", stored)).toBe(false);
    expect(await verifyAgainstNothing("correct horse battery")).toBe(false);
  });

  it("never gives the same hash twice", async () => {
    expect(await hashPassword("same password")).not.toBe(await hashPassword("same password"));
  });
});

describe("secret box", () => {
  const key = randomBytes(32);
  const secret = Buffer.from("totp secret");

  it("opens what it sealed", () => {
    expect(unseal(key, seal(key, secret, "user-1"), "user-1")).toEqual(secret);
  });

  it("refuses another key, another user and a changed ciphertext", () => {
    const sealed = seal(key, secret, "user-1");
    const [version, iv, tag, body] = sealed.split(".") as [string, string, string, string];
    const changed = Buffer.from(body, "base64url");
    changed.writeUInt8(changed.readUInt8(0) ^ 1, 0);
    const tampered = [version, iv, tag, changed.toString("base64url")].join(".");
    expect(() => unseal(randomBytes(32), sealed, "user-1")).toThrow();
    expect(() => unseal(key, sealed, "user-2")).toThrow();
    expect(() => unseal(key, tampered, "user-1")).toThrow();
  });
});
