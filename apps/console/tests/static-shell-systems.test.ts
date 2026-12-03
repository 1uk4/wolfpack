/** Every system of the static shell has a manifest that git will commit (an ignore rule once dropped `knowledge/`). */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { SYSTEM_IDS } from "../src/shared/manifest.ts";

const consoleDir = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("static shell systems", () => {
	for (const id of SYSTEM_IDS) {
		it(`${id}: manifest exists and is not git-ignored`, () => {
			const file = join(consoleDir, "src", "systems", id, "index.ts");
			assert.ok(existsSync(file), `missing ${file}`);
			const r = spawnSync("git", ["check-ignore", "-q", file], { cwd: consoleDir });
			assert.notEqual(r.status, 0, `src/systems/${id}/index.ts is git-ignored`);
		});
	}
});
