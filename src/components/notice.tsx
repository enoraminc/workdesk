"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

type Notice = { show(text: string): void; focusHeading(): void };

const NoticeContext = createContext<Notice>({ show: () => {}, focusHeading: () => {} });
export const useNotice = () => useContext(NoticeContext);

/**
 * One live region for the whole page. It is always there, so screen readers
 * announce every change, and it outlives the form that the message is about.
 */
export function NoticeArea({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [message, setMessage] = useState({ text: "", pathname });
  const notice = useMemo<Notice>(
    () => ({
      show: (text) => setMessage({ text, pathname }),
      focusHeading() {
        // The heading stays in place while the rest of the page changes.
        const heading = document.querySelector<HTMLElement>("main h1");
        heading?.setAttribute("tabindex", "-1");
        heading?.focus();
      },
    }),
    [pathname],
  );
  // The message floats over the page, so it goes as soon as someone moves on.
  // Pressing a button with the keyboard counts as a click too.
  useEffect(() => {
    const clear = () => setMessage((old) => (old.text ? { ...old, text: "" } : old));
    document.addEventListener("click", clear, { capture: true });
    return () => document.removeEventListener("click", clear, { capture: true });
  }, []);
  // A message belongs to the page it appeared on.
  const text = message.pathname === pathname ? message.text : "";
  return (
    <NoticeContext value={notice}>
      {children}
      <p role="status" className="notice">
        {text}
      </p>
    </NoticeContext>
  );
}
