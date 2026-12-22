import type { ReactNode } from "react";

/**
 * Asks before doing something that cannot be undone, or easily regretted. The
 * first click only opens the question. It is a <details> element, so it works
 * without JavaScript and from the keyboard.
 */
export function Confirm({ label, question, children }: { label: ReactNode; question: string; children: ReactNode }) {
  return (
    <details className="confirm">
      <summary>{label}</summary>
      <div className="confirm-body">
        <p>{question}</p>
        {children}
      </div>
    </details>
  );
}
