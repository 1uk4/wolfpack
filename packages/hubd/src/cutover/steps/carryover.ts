import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readSigningKey } from "../../signing-key.js";
import { approvalsFile } from "../../work-approvals.js";
import { tokensFile } from "../../layout.js";
import type { CutoverContext, CutoverStep } from "../types.js";

/**
 * Carry the small hub-side state across the switch (G3 formats):
 * - tokens, pairings, approvals, owner prefs share the new hub's paths and formats: check-only (a corrupt file stops apply);
 * - signing key lives at auth/signing-key.json in both: kept in place; if absent, signed-token clients must re-pair (checklist);
 * - pref graph.render-settings is copied to console.render-settings (original kept, target never overwritten);
 * - graph positions from the old console's data dir are written to <hubData>/graph-positions.json when that file is absent.
 *   Writing before first start wins: the hub's positions store reads the file lazily and only merges afterwards.
 */
const prefFile = (c: CutoverContext, key: string) => join(c.hubData, "prefs", "owner", `${key}.json`);
const positionsTarget = (c: CutoverContext) => join(c.hubData, "graph-positions.json");
const positionsSource = (c: CutoverContext) => (c.oldConsoleData ? join(c.oldConsoleData, "graph", "positions.json") : undefined);
const checklistFile = (c: CutoverContext) => join(c.backupDir, "checklist.d", "carryover.md");

const needsRender = (c: CutoverContext) => existsSync(prefFile(c, "graph.render-settings")) && !existsSync(prefFile(c, "console.render-settings"));
const needsPositions = (c: CutoverContext) => {
  const s = positionsSource(c);
  return !existsSync(positionsTarget(c)) && s !== undefined && existsSync(s);
};

function deviceNames(c: CutoverContext): string[] {
  try {
    const j = JSON.parse(readFileSync(tokensFile(c.hubData), "utf8")) as { tokens?: { label?: string; kind?: string }[] };
    return (j.tokens ?? []).filter((t) => t.kind !== "worker").map((t) => t.label ?? "unnamed");
  } catch {
    return [];
  }
}

/** The owner's to-do lines; empty when nothing is left. */
function checklistLines(c: CutoverContext): string[] {
  const lines: string[] = [];
  if (!readSigningKey(c.hubData)) {
    const names = deviceNames(c);
    lines.push(`- The old data has no signing key: signed-token clients must re-pair${names.length ? ` (${names.join(", ")})` : ""}. The new hub makes a key on first use.`);
  }
  if (!existsSync(positionsTarget(c)) && !needsPositions(c)) {
    lines.push("- Graph positions were not carried over: re-run with `--old-console-data <dir>` (the old console's data dir, holding graph/positions.json) before the new hub's first start, or accept a fresh layout.");
  }
  return lines;
}

/** Corrupt carried files stop apply: the new hub would not read them. */
function assertFormats(c: CutoverContext): void {
  for (const f of [tokensFile(c.hubData), approvalsFile(c.hubData)]) {
    if (existsSync(f)) {
      try {
        JSON.parse(readFileSync(f, "utf8"));
      } catch (e) {
        throw new Error(`${f} is not valid JSON: ${(e as Error).message}`);
      }
    }
  }
}

export const carryover: CutoverStep = {
  name: "carryover",
  check(c) {
    if (needsRender(c) || needsPositions(c)) return { state: "pending", detail: "prefs or positions to copy" };
    if (checklistLines(c).length && !existsSync(checklistFile(c))) return { state: "pending", detail: "checklist to write" };
    return { state: "done" };
  },
  plan(c) {
    const out = ["check tokens, pairings, approvals parse (no copy)"];
    if (needsRender(c)) out.push("copy pref graph.render-settings to console.render-settings");
    if (needsPositions(c)) out.push(`write ${positionsTarget(c)} from the old console positions`);
    for (const l of checklistLines(c)) out.push(`checklist: ${l.slice(2)}`);
    return out;
  },
  run(c) {
    assertFormats(c);
    if (needsRender(c)) copyFileSync(prefFile(c, "graph.render-settings"), prefFile(c, "console.render-settings"));
    if (needsPositions(c)) {
      const raw = readFileSync(positionsSource(c)!, "utf8");
      JSON.parse(raw);
      writeFileSync(positionsTarget(c), raw, { flag: "wx" });
    }
    const lines = checklistLines(c);
    if (lines.length && !existsSync(checklistFile(c))) {
      mkdirSync(dirname(checklistFile(c)), { recursive: true });
      writeFileSync(checklistFile(c), lines.join("\n") + "\n");
    }
  },
};
