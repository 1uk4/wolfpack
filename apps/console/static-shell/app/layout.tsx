import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import type { ReactNode } from "react";
import "katex/dist/katex.min.css";
import "@xyflow/react/dist/style.css";
import "./globals.css";

// Chrome and prose are Inter, code is Geist Mono; globals.css reads the two variables.
const ui = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const prose = Inter({ subsets: ["latin"], variable: "--font-inter" });

const DARK = "#0f141a";

export const metadata: Metadata = {
  title: "Wolfpack Console",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/icons/icon-192.png",
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: { capable: true, title: "Wolfpack", statusBarStyle: "default" },
};

// Fixed in place like an iOS app: no pinch zoom (globals.css adds touch-action for iOS Safari, which ignores these). Android keyboards resize the layout.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: DARK,
  interactiveWidget: "resizes-content",
};

// The console is dark for now: data-theme="dark" is the default, and Settings can still change it (applyThemePreference).
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" className={`${ui.variable} ${prose.variable}`}>
      <body className="min-h-app antialiased">
        <div aria-hidden className="wp-status-strip" />
        {children}
      </body>
    </html>
  );
}
