import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";
import tsParser from "@typescript-eslint/parser";
import importPlugin from "eslint-plugin-import";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import consoleA11y from "./eslint-rules/index.mjs";

// Layering rules only (see docs/architecture.md); this is not a style linter.
//   components/  -> only the "@/src/core" barrel
//   app/         -> only the "@/src/core" and "@/src/server" barrels
//   src/core/    -> never agent, server or store
//   src/agent/   -> never server or store
const layer = (target, from, message, except) => ({ target, from, message, ...(except ? { except } : {}) });

export default defineConfig([
	globalIgnores([".next/**", "node_modules/**", "data/**", "next-env.d.ts", "scripts/**", "electron/**", "dist/**", "static-shell/out/**", "static-shell/.next/**", "static-shell/next-env.d.ts"]),
	{
		// Systems import only their own folder and src/shared (13-console.md section 2).
		files: ["src/systems/**/*.{ts,tsx}"],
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
			// Phone shell primitives (top of app/globals.css) are the only place for env(safe-area-inset-*), dvh and 100vh.
			"console-a11y/no-raw-viewport": "error",
		},
	},
	{
		files: ["**/*.{js,mjs,ts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "@next/next": nextPlugin, import: importPlugin, "react-hooks": reactHooks },
		settings: { "import/resolver": { typescript: { alwaysTryTypes: true } } },
		rules: {
			...nextPlugin.configs.recommended.rules,
			"react-hooks/exhaustive-deps": "error",
			"import/no-restricted-paths": [
				"error",
				{
					zones: [
						layer("./components", "./src", "components/ may import only the core barrel: @/src/core.", ["./core/index.ts"]),
						layer("./app", "./src", "app/ may import only the barrels @/src/core and @/src/server.", [
							"./core/index.ts",
							"./server/index.ts",
						]),
						layer(
							"./src/core",
							["./src/agent", "./src/server", "./src/store"],
							"src/core is pure: it never imports agent, server or store.",
						),
						layer(
							"./src/agent",
							["./src/server", "./src/store"],
							"src/agent never imports server or store; dependencies are passed in.",
						),
					],
				},
			],
		},
	},
]);
