/**
 * `wolfpack memory migrate [--dry-run]`: move a wolf's den from the legacy topics folder to the focus layout
 * (topics by workspace, pack and inbox; pool lines stamped with their focus). Local, on the wolf's own host.
 * A topic or observation tied to a work item files under that item's workspace. A focus's workspace is the item's domain
 * (packages/harness/src/wolfd/focus.ts:49, `item.domain`), so it is read offline from the id `work-<domain>-<id>`.
 * The wolf must be stopped: a wolfd answering on its unix socket counts as live and the command refuses.
 */
import { request } from "node:http";
import { discoverWolves } from "@wolfpack/engine";
import type { MigrationPlan, MigrationResult } from "@wolfpack/memory";
import { CliError } from "../cli/errors.js";
import type { Ctx, Flags } from "../cli/table.js";

type Write = (chunk: string) => void;
const stdout: Write = (chunk) => void process.stdout.write(chunk);

/** True when a wolfd answers GET /v1/wolves on the unix socket at `path` (same probe wolfd uses on its own socket). */
export function socketAnswers(path: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ socketPath: path, path: "/v1/wolves", method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}

export function formatPlan(plan: MigrationPlan): string {
  if (plan.alreadyMigrated) return "den already uses the focus layout; nothing to do\n";
  const lines = plan.topics.map((t) => `  ${t.id}: ${t.from} -> ${t.place}`);
  const out = [`${plan.topics.length} topic(s):`, ...lines, `${plan.poolLinesToStamp} pool line(s) to stamp with a focus`];
  if (plan.unresolvedItems.length) out.push(`${plan.unresolvedItems.length} work item(s) with no workspace (filed to the inbox): ${plan.unresolvedItems.join(", ")}`);
  return out.join("\n") + "\n";
}

export async function memoryMigrate(ctx: Ctx, flags: Flags, write: Write = stdout): Promise<void> {
  const { wolves } = discoverWolves();
  const wolf = ctx.wolf ? wolves.find((w) => w.config.identity.name === ctx.wolf) : wolves.length === 1 ? wolves[0] : undefined;
  if (!wolf) throw new CliError("failed", ctx.wolf ? `no wolf named ${ctx.wolf} on this host` : "name the wolf: wolfpack memory migrate --wolf <name>");
  const { den, serve } = wolf.config;
  const { applyMigration, WolfLiveError, workspaceOfWorkId } = await import("@wolfpack/memory");
  const dryRun = flags["dry-run"] === true;
  let result: MigrationResult;
  try {
    result = await applyMigration(den, { dryRun, isLive: () => socketAnswers(serve.socket), resolveWorkspace: workspaceOfWorkId });
  } catch (e) {
    if (e instanceof WolfLiveError) throw new CliError("conflict", `${e.message} (wolfd answers on ${serve.socket})`);
    throw e;
  }
  if (dryRun || !result.applied) {
    write(formatPlan(result.plan));
    if (result.cleaned?.length) write(`removed ${result.cleaned.length} old topic file(s) whose copy was verified\n`);
    if (result.leftover?.length) write(`${result.leftover.length} old topic file(s) kept, no verified copy in a place: ${result.leftover.join(", ")}\n`);
    return;
  }
  write(`migrated ${result.plan.topics.length} topic(s), stamped ${result.plan.poolLinesToStamp} pool line(s); backup in ${result.backupDir}\n`);
}
