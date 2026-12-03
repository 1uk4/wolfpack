/**
 * Host service health checks — Tailscale.
 *
 * These run on the VPS inside the agent and are surfaced through /health so
 * the wolfpack CLI can show tailnet + sync status alongside wolves.
 *
 * Both checks are defensive: a missing binary, stopped service, or unreachable
 * API degrades to `ok: false` with a reason rather than throwing.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ServiceHealth } from "./types.js";

const exec = promisify(execFile);

/** Tailscale: installed, backend running, authenticated, tailnet IP, peers online. */
export async function checkTailscale(): Promise<ServiceHealth> {
  try {
    const { stdout } = await exec("tailscale", ["status", "--json"], {
      timeout: 5000,
    });
    const s = JSON.parse(stdout) as {
      BackendState?: string;
      Self?: { TailscaleIPs?: string[]; Online?: boolean };
      Peer?: Record<string, { Online?: boolean }>;
    };

    const state = s.BackendState ?? "Unknown";
    const running = state === "Running";
    const ip = s.Self?.TailscaleIPs?.[0];
    const peers = s.Peer ? Object.values(s.Peer) : [];
    const peersOnline = peers.filter((p) => p.Online).length;

    return {
      name: "tailscale",
      ok: running && !!ip,
      state,
      detail: running
        ? `${ip ?? "no-ip"} · ${peersOnline}/${peers.length} peers online`
        : `backend ${state}`,
    };
  } catch (err) {
    return {
      name: "tailscale",
      ok: false,
      state: "unavailable",
      detail: notFound(err) ? "not installed" : String(err),
    };
  }
}

/** Run the host service checks in parallel. */
export async function checkServices(): Promise<ServiceHealth[]> {
  return Promise.all([checkTailscale()]);
}

function notFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}
