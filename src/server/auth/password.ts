import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);

// One of the settings OWASP lists as equivalent. It needs 32 MB per hash, less
// than the usual N=2^17, so a burst of sign-ins cannot exhaust memory.
const COST = { log2N: 15, r: 8, p: 3 };
const KEY_LENGTH = 32;

/** Returns scrypt$log2N$r$p$salt$key. The cost is stored so it can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await stretch(password, salt, COST);
  return ["scrypt", COST.log2N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, log2N, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) throw new Error("Unknown password hash format");
  const expected = Buffer.from(key, "base64");
  const actual = await stretch(password, Buffer.from(salt, "base64"), {
    log2N: Number(log2N),
    r: Number(r),
    p: Number(p),
  });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

let decoy: Promise<string> | undefined;
const getDecoy = () => (decoy ??= hashPassword(randomBytes(16).toString("hex")));

/** Called at start-up, so that the first unknown email is not slower than the rest. */
export async function prepareDecoy(): Promise<void> {
  await getDecoy();
}

/**
 * Does the same work as a real check and always fails. Used when the email is
 * unknown, so that response time does not reveal which emails have accounts.
 */
export async function verifyAgainstNothing(password: string): Promise<false> {
  await verifyPassword(password, await getDecoy());
  return false;
}

function stretch(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
  const N = 2 ** cost.log2N;
  // The same password typed on two keyboards can differ in Unicode form.
  return derive(password.normalize("NFKC"), salt, KEY_LENGTH, {
    N,
    r: cost.r,
    p: cost.p,
    maxmem: 256 * N * cost.r,
  });
}
