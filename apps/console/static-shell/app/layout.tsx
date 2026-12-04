import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

const LIGHT = "#ffffff";
const DARK = "#0f141a";

export const metadata: Metadata = {
	title: "Wolfpack Console",
	manifest: "/manifest.webmanifest",
	icons: {
		icon: "/icons/icon-192.png",
		apple: "/icons/apple-touch-icon.png",
	},
	appleWebApp: { capable: true, title: "Wolfpack", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	viewportFit: "cover",
	themeColor: [
		{ media: "(prefers-color-scheme: light)", color: LIGHT },
		{ media: "(prefers-color-scheme: dark)", color: DARK },
	],
};

export default function Layout({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<body>{children}</body>
		</html>
	);
}
