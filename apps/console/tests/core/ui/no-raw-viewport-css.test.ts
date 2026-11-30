import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const appDir = path.join(import.meta.dirname, "../../../app");
const RAW = /env\(\s*safe-area-inset|\d(?:dvh|svh|lvh)\b|\b100vh\b/;

function cssFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? cssFiles(path.join(dir, e.name)) : e.name.endsWith(".css") ? [path.join(dir, e.name)] : []));
}

// Comments may mention the units; only declarations count.
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("raw viewport units in css", () => {
	it("appear only inside the phone shell primitives block of globals.css", () => {
		const offenders: string[] = [];
		for (const file of cssFiles(appDir)) {
			let css = readFileSync(file, "utf8");
			if (file.endsWith("globals.css")) {
				const start = css.indexOf("PHONE SHELL PRIMITIVES");
				const end = css.indexOf("END PHONE SHELL PRIMITIVES");
				assert.ok(start >= 0 && end > start, "the primitives block is delimited");
				css = css.slice(0, start) + css.slice(end);
			}
			stripComments(css).split("\n").forEach((line, i) => {
				if (RAW.test(line)) offenders.push(`${path.relative(appDir, file)}:${i + 1} ${line.trim()}`);
			});
		}
		assert.deepEqual(offenders, []);
	});
});
