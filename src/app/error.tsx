"use client";

import { PlainPage } from "@/components/page-frame";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <PlainPage title="Something went wrong">
      <p>The page could not be loaded. The problem has been logged.</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </PlainPage>
  );
}
