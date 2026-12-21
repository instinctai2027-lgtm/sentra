import type { Metadata, Viewport } from "next";
import "./globals.css";
import { dir, getLang } from "@/lib/i18n";

export const metadata: Metadata = {
  title: "Sentra",
  description: "Sentra: a personal study-only environment, dashboard plus a local Windows enforcement agent.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#07080c",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await getLang();
  return (
    <html lang={lang} dir={dir(lang)}>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
