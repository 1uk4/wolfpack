import { statSync } from "node:fs";
import { checkTestRules, type TestRules } from "../guards/command-guard.js";
import { findWorkspaceFile, readWorkspaceFile } from "@wolfpack/workspaces";

const cache = new Map<string, { mtimeMs: number; rules: TestRules | undefined }>();

/** The `tests:` rules of the workspace.yaml at or above `cwd`, cached per file (re-read when it changes). A missing or invalid file means no rules. */
export function testRulesFor(cwd: string): TestRules | undefined {
  try {
    const path = findWorkspaceFile(cwd);
    if (!path) return undefined;
    const mtimeMs = statSync(path).mtimeMs;
    const hit = cache.get(path);
    if (hit && hit.mtimeMs === mtimeMs) return hit.rules;
    const rules = readWorkspaceFile(path).testRules;
    cache.set(path, { mtimeMs, rules });
    return rules;
  } catch {
    return undefined;
  }
}

/** A refusal when the workspace of `cwd` declares `tests:` rules and the command bypasses them, else null. */
export function checkWorkspaceTests(command: string, cwd: string): string | null {
  return checkTestRules(command, testRulesFor(cwd));
}
