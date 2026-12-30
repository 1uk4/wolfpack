#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { POSTHOG_ROWS } from "../src/systems/pack/model/posthog-rows.ts";

const file = process.argv[2];
if (!file) {
  console.error("usage: draft-posthog-rows.mjs <captured tools/list .json>");
  process.exit(2);
}
const json = JSON.parse(readFileSync(file, "utf8"));
const tools = Array.isArray(json) ? json : (json.tools ?? json.result?.tools);
if (!Array.isArray(tools)) {
  console.error("that file holds no tools/list answer");
  process.exit(2);
}
const names = new Set(tools.map((t) => t.name));
const listed = new Set(POSTHOG_ROWS.flatMap((r) => r.tools));
const missing = [...listed].filter((n) => !names.has(n));
const candidates = tools.filter(
  (t) =>
    !listed.has(t.name) &&
    t.annotations?.readOnlyHint === true &&
    !/-(actors|run|create|update|delete|simulate)(-|$)|person|recording|session|execute/.test(t.name),
);
console.log(`${tools.length} tools, ${listed.size} in rows`);
console.log(`In rows but not in the capture: ${missing.join(" ") || "none"}`);
console.log("In no row. Read each description and input schema before adding one; a name proves nothing:");
for (const t of candidates) console.log(`  ${t.name}`);
if (missing.length) process.exitCode = 1;
