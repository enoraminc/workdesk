import { NextResponse, type NextRequest } from "next/server";
import { localOrigin } from "@/server/config";
import { isAllowedOrigin } from "@/server/request-origin";

// Runs before every page and action. It does not check who is signed in: that
// happens next to the data, in src/server/request.ts and in the database.

const development = process.env.NODE_ENV === "development";

export function proxy(request: NextRequest): NextResponse {
  // In production src/instrumentation.ts has already insisted on APP_ORIGIN.
  const appOrigin = process.env.APP_ORIGIN || localOrigin(process.env);
  if (!isAllowedOrigin(request.method, request.headers.get("origin"), appOrigin)) {
    return new NextResponse(`Refused: this request did not come from ${appOrigin}.\n`, { status: 403 });
  }

  const policy = contentSecurityPolicy(Buffer.from(crypto.randomUUID()).toString("base64"));
  const headers = new Headers(request.headers);
  // Next.js reads the nonce from this header and adds it to its own scripts.
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'none'",
    // React needs eval for error traces in development only.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    // The development server injects styles; the production build links a file.
    `style-src 'self'${development ? " 'unsafe-inline'" : ""}`,
    // Only the development overlay loads a font.
    ...(development ? ["font-src 'self'"] : []),
    "img-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const config = {
  // Everything except build output. No exception for prefetches, as the Next.js
  // guide suggests, because a header would then be enough to skip the origin check.
  matcher: "/((?!_next/static).*)",
};
