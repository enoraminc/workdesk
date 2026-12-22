const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Protects against cross-site request forgery. Browsers attach an Origin header
 * to every request that can change something, and a page cannot fake it. A
 * request without one is refused too: real browsers always send it.
 */
export function isAllowedOrigin(method: string, origin: string | null, appOrigin: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase()) || origin === appOrigin;
}

/**
 * The caller's address according to the outermost trusted proxy. Everything to
 * the left of it in X-Forwarded-For was written by the caller and means nothing.
 */
export function clientAddress(forwardedFor: string | null, trustedProxies: number): string | undefined {
  if (trustedProxies === 0 || !forwardedFor) return undefined;
  return forwardedFor.split(",").at(-trustedProxies)?.trim() || undefined;
}
