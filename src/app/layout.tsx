import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { NoticeArea } from "@/components/notice";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Workdesk", template: "%s · Workdesk" },
  description: "Work orders for small service companies. A sample application with made-up data.",
  robots: { index: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#e9eeea" },
    { media: "(prefers-color-scheme: dark)", color: "#111614" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page is rendered per request: the CSP nonce would not work otherwise.
  await connection();
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <NoticeArea>{children}</NoticeArea>
      </body>
    </html>
  );
}
