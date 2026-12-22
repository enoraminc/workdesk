import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Otherwise `next dev` writes an AGENTS.md into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Loaded from node_modules at run time instead of being bundled.
  serverExternalPackages: ["pg", "@electric-sql/pglite"],
  headers: () =>
    // The Content-Security-Policy needs a fresh nonce per request: see src/proxy.ts.
    Promise.resolve([
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(), payment=()" },
          // Browsers ignore this over plain http. Whether it should also cover
          // subdomains depends on who else uses the parent domain.
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
        ],
      },
    ]),
};

export default nextConfig;
