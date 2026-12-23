import { defineConfig, globalIgnores } from "eslint/config";
import tsParser from "@typescript-eslint/parser";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import consoleA11y from "./eslint-rules/index.mjs";

// Layering and accessibility rules only (see docs/architecture/console.md); this is not a style linter.
export default defineConfig([
	globalIgnores([".next/**", "node_modules/**", "data/**", "next-env.d.ts", "scripts/**", "electron/**", "dist/**", "static-shell/out/**", "static-shell/.next/**", "static-shell/next-env.d.ts"]),
	{
		// The TypeScript parser is needed so the rules below can read .ts and .tsx files.
		files: ["**/*.{ts,tsx,mjs}"],
		languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
	},
	{
		// Systems import only their own folder and src/shared (docs/architecture/console.md). Tests sit next to source
		// but may mount other systems and the src/testing helpers, as they did from the old tests/ tree.
		files: ["src/systems/**/*.{ts,tsx}"],
		ignores: ["**/*.test.{ts,tsx}"],
		plugins: { "console-a11y": consoleA11y },
		rules: { "console-a11y/no-cross-system-import": "error" },
	},
	{
		files: ["**/*.tsx"],
		plugins: { "jsx-a11y": jsxA11y, "console-a11y": consoleA11y },
		rules: {
			...jsxA11y.flatConfigs.recommended.rules,
			// Local rules (eslint-rules/): icon-only buttons need a name; interactive targets under 44px need a hit area (`hit-area` helper in globals.css).
			"console-a11y/icon-button-name": "error",
			"console-a11y/small-tap-target": "error",
			// Phone shell primitives (top of static-shell/app/globals.css) are the only place for env(safe-area-inset-*), dvh and 100vh.
			"console-a11y/no-raw-viewport": "error",
		},
	},
	{
		// Effect dependency checks for React code, plus the Next rules for the static shell.
		files: ["**/*.{ts,tsx}"],
		plugins: { "@next/next": nextPlugin, "react-hooks": reactHooks },
		// The only Next app is the static shell.
		settings: { next: { rootDir: "static-shell/" } },
		rules: {
			...nextPlugin.configs.recommended.rules,
			"react-hooks/exhaustive-deps": "error",
		},
	},
]);
