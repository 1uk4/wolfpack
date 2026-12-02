/**
 * wolfpack machine status <name> — health of a host via agent API
 */

import { AgentClient } from "../agent-client.js";
import { loadConfig, getHost } from "../config.js";
import { c } from "../render.js";
import { CliError } from "../cli/errors.js";

export async function hostStatus(name?: string): Promise<void> {
  const config = loadConfig();
  const hostName = name ?? config.defaultHost;

  if (!hostName) {
    throw new CliError("failed", "No host specified and no default host set.");
  }

  const host = getHost(config, hostName);
  if (!host) {
    throw new CliError("failed", `Host '${hostName}' not found.`);
  }

  const client = new AgentClient(host);

  try {
    const ping = await client.ping();
    console.log(c.green(`✓ ${hostName} — agent v${ping.version}`));

    const health = (await client.health()) as Record<string, unknown>;
    console.log();
    console.log(`  Hostname: ${health.hostname}`);
    console.log(`  Uptime:   ${health.uptime}`);

    const mem = health.memory as Record<string, number>;
    const disk = health.disk as Record<string, unknown>;
    console.log(`  Memory:   ${mem.percent}%`);
    console.log(`  Disk:     ${disk.percent}%`);

    // Service health (Tailscale, den-backup Syncthing)
    const services =
      (health.services as Array<Record<string, unknown>>) ?? [];
    if (services.length) {
      console.log(`  Services:`);
      for (const s of services) {
        const marker = s.ok ? c.green("🟢") : c.red("🔴");
        console.log(
          `    ${marker} ${String(s.name).padEnd(10)} ${c.dim(String(s.state))} ${c.dim(String(s.detail))}`,
        );
      }
    }

    const wolves = (health.wolves as Array<Record<string, unknown>>) ?? [];
    console.log(`  Wolves:   ${wolves.length}`);

    for (const w of wolves) {
      const marker = w.active ? c.green("🟢") : c.red("🔴");
      console.log(`    ${marker} ${w.name} (${w.id}) — ${w.serviceState}`);
    }
  } catch (err) {
    throw new CliError("failed", `Failed to reach agent on ${hostName}: ${err}`);
  }
}
