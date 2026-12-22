"use client";

import { useSyncExternalStore } from "react";
import { PlainPage } from "@/components/page-frame";

export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const online = useSyncExternalStore(watchConnection, () => navigator.onLine, () => true);
  return (
    <PlainPage title="Something went wrong">
      <p>
        {online ? "The page could not be loaded." : "You seem to be offline."}
        {/* Only an error on the server has a digest, and only those are in its log. */}
        {error.digest && ` The problem has been logged under ${error.digest}.`}
      </p>
      <button type="button" onClick={() => retry()}>
        Try again
      </button>
    </PlainPage>
  );
}

function watchConnection(changed: () => void) {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}
