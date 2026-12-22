"use client";

import { useLinkStatus } from "next/link";

/** Put inside a Link. Shows that the click was noticed while the page is on its way. */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return <span aria-hidden className={pending ? "link-pending active" : "link-pending"} />;
}
