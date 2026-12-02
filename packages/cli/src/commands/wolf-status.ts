/**
 * wolfpack wolf status <wolf>
 *
 * Works for local and remote wolves via WolfBackend.
 */

import { resolveBackend } from "../backend/index.js";
import { stampExtension } from "../bundle.js";
import { loadConfig } from "../config.js";
import { checkModelDrift } from "../model-drift.js";
import { c } from "../render.js";
import { CliError } from "../cli/errors.js";

export async function wolfStatus(
  nameOrId: string,
  opts: { host?: string },
): Promise<void> {
  try {
    const backend = resolveBackend(opts.host);
    const s = await backend.status(nameOrId);
    const marker = s.active ? c.green("🟢") : c.red("🔴");

    console.log(`${marker} ${c.bold(s.name)} (${s.id})  ${c.dim(`@${s.host}`)}`);
    console.log(`  Runtime:  ${s.runtime}`);
    console.log(`  State:    ${s.serviceState}`);
    if (s.since) console.log(`  Since:    ${s.since}`);

    if (s.memory) {
      const m = s.memory;
      const age = Math.round((Date.now() - m.updatedAt) / 1000);
      console.log(
        `  Memory:   ${m.enabled ? c.green("on") : c.dim("off")} · ${m.observations} obs · ${m.poolTokens}/${m.consolidateAt} tok · $${m.totalCostUsd.toFixed(3)} ${c.dim(`(${age}s ago)`)}`,
      );
    }
    if (s.bundle && s.bundle.length) {
      console.log(`  Extensions:`);
      let drift = 0;
      for (const ext of s.bundle) {
        const current = await stampExtension(ext.key);
        let tag: string;
        if (!current) {
          tag = c.dim("(not in repo)");
        } else if (current.hash === ext.hash) {
          tag = c.green("up to date");
        } else {
          drift++;
          const bump = current.version !== ext.version ? ` → ${current.version}` : " (content changed)";
          tag = c.yellow(`out of date${bump}`);
        }
        console.log(`    ${ext.key}@${ext.version}  ${tag}`);
      }
      if (drift > 0) {
        console.log(c.yellow(`  ${drift} extension(s) out of date — run: wolfpack pack apply ${s.name}`));
      }
    }
    if (s.host !== "local" && s.runtime === "pi-durable") {
      const models = checkModelDrift(loadConfig(), {
        config: s.modelConfig,
        deployedHash: s.modelTableHash,
      });
      console.log(
        `  Models:   ${models.stale ? c.yellow(`${models.reason} — run: wolfpack pack apply ${s.name}`) : c.green("up to date")}`,
      );
    }
    if (s.domains !== undefined) {
      console.log(
        `  Domains:  ${s.domains.length ? s.domains.join(", ") : c.dim("none")}`,
      );
    }
    if (s.error) console.log(`  Error:    ${c.red(s.error)}`);
  } catch (err) {
    throw new CliError("failed", `Failed: ${err instanceof Error ? err.message : err}`);
  }
}
