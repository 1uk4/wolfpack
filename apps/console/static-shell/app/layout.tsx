import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
	title: "Wolfpack Console",
	manifest: "/manifest.webmanifest",
	icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
	appleWebApp: { capable: true, title: "Wolfpack", statusBarStyle: "black-translucent" },
};
export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	viewportFit: "cover",
	themeColor: [
		{ media: "(prefers-color-scheme: light)", color: "#ffffff" },
		{ media: "(prefers-color-scheme: dark)", color: "#0f141a" },
	],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en">
			<body>{children}</body>
		</html>
	);
}
