import type { ReactNode } from "react";

/** A single narrow column, for pages outside an organization. */
export function PlainPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main id="main" className="plain-page">
      <p className="wordmark">Workdesk</p>
      <h1>{title}</h1>
      {children}
    </main>
  );
}
