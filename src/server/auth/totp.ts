import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// RFC 6238 time-based codes, with the settings every authenticator app expects:
// HMAC-SHA-1, 6 digits, 30 seconds.
const STEP_SECONDS = 30;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

export function stepAt(time: Date): number {
  return Math.floor(time.getTime() / 1000 / STEP_SECONDS);
}

export function totpCode(
  secret: Buffer,
  step: number,
  { digits = 6, algorithm = "sha1" }: { digits?: number; algorithm?: string } = {},
): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac(algorithm, secret).update(counter).digest();
  // Dynamic truncation, RFC 4226 section 5.3.
  const offset = mac[mac.length - 1]! & 0x0f;
  const number = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** digits).padStart(digits, "0");
}

/**
 * Returns the time step the code belongs to, or undefined. Accepts one step
 * either side for clock drift. Steps up to lastUsedStep are refused, so a code
 * that was seen over someone's shoulder cannot be used a second time.
 */
export function matchTotp(
  secret: Buffer,
  code: string,
  { now, lastUsedStep }: { now: Date; lastUsedStep: number },
): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const current = stepAt(now);
  let match: number | undefined;
  for (const step of [current - 1, current, current + 1]) {
    const equal = timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code));
    if (equal && step > lastUsedStep) match ??= step;
  }
  return match;
}

export function toBase32(bytes: Buffer): string {
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? [])
    .map((chunk) => BASE32[parseInt(chunk.padEnd(5, "0"), 2)])
    .join("");
}

/** The link that authenticator apps open. */
export function otpauthUri(secret: Buffer, email: string): string {
  const query = new URLSearchParams({ secret: toBase32(secret), issuer: "Workdesk" });
  return `otpauth://totp/Workdesk:${encodeURIComponent(email)}?${query}`;
}
