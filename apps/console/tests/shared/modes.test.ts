import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { detectMode } from "../../src/shared/modes.ts";

const ok = async () => new Response("{}", { status: 200 });

describe("detectMode", () => {
	it("stays in hub mode outside the desktop bundle and makes no probe", async () => {
		let calls = 0;
		const r = await detectMode({ desktopBundle: false, directOrigin: "http://127.0.0.1:7141", fetch: async () => { calls++; return ok(); } });
		assert.deepEqual([r, calls], [{ mode: "hub", baseUrl: "" }, 0]);
	});

	it("picks the direct path in the desktop bundle when the configured probe answers", async () => {
		const seen: string[] = [];
		const r = await detectMode({ desktopBundle: true, directOrigin: "http://127.0.0.1:7141/", probePath: "/healthz", fetch: async (u) => { seen.push(String(u)); return ok(); } });
		assert.deepEqual([r, seen], [{ mode: "direct", baseUrl: "http://127.0.0.1:7141/direct" }, ["http://127.0.0.1:7141/healthz"]]);
	});

	it("falls back to hub mode when the probe fails, answers an error, or no origin is set", async () => {
		const down = await detectMode({ desktopBundle: true, directOrigin: "http://127.0.0.1:1", fetch: async () => { throw new Error("refused"); } });
		const bad = await detectMode({ desktopBundle: true, directOrigin: "http://127.0.0.1:1", fetch: async () => new Response("", { status: 503 }) });
		const none = await detectMode({ desktopBundle: true, fetch: ok });
		assert.deepEqual([down.mode, bad.mode, none.mode], ["hub", "hub", "hub"]);
	});
});

// The new shell may not reach the retired modes (F16-8): walk the static shell's relative import graph from its entry page.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORBIDDEN = [/relay-mode/, /single-mac/, /hub-auth/, /response-cache/, /console-client/, /(^|\/)mock(\.|\/|$)/, /(^|\/)app\/api\/|^\/api\/|src\/server\//];
const SPEC = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

function resolveLocal(from: string, spec: string): string | undefined {
	if (!spec.startsWith(".")) return undefined;
	const base = resolve(dirname(from), spec);
	for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (existsSync(c) && /\.tsx?$/.test(c)) return c;
	return undefined;
}

describe("the new shell's import graph", () => {
	it("reaches no retired mode: relay, single-Mac, hub-auth, response cache, console-client modes, mock SDK", () => {
		const seen = new Set<string>();
		const bad: string[] = [];
		const walk = (file: string) => {
			if (seen.has(file)) return;
			seen.add(file);
			// A type-only import is erased at build time: it reaches no module at runtime.
			const src = readFileSync(file, "utf8").replace(/(?:import|export) type\b[^;]*?from\s*["'][^"']+["'];?/gs, "");
			for (const m of src.matchAll(SPEC)) {
				const spec = m[1]!;
				if (FORBIDDEN.some((f) => f.test(spec)) || /^@wolfpack\/client$|@wolfpack\/client\/(?!browser)/.test(spec)) bad.push(`${file.replace(root, "")} -> ${spec}`);
				const next = resolveLocal(file, spec);
				if (next) walk(next);
			}
		};
		walk(resolve(root, "static-shell/app/page.tsx"));
		walk(resolve(root, "static-shell/app/layout.tsx"));
		assert.ok(seen.size > 3, "the walk found the shell's files");
		assert.deepEqual(bad, []);
	});
});
