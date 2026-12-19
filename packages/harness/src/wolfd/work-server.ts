/**
 * The sandbox's default work server: hubd's `work-server` child process (the same one workerd spawns), started on the sandbox
 * root. The child takes the work-writer lock, publishes the run file and exits when its stdin closes, so closing the handle (or
 * wolfd dying) never leaves it behind.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnWorkServer } from "@wolfpack/engine";
import type { StartWorkServer } from "./sandbox.js";

/** WOLFD_HUBD_ENTRY, WORKERD_HUBD_ENTRY, /opt/wolfpack-hubd/current/hubd.mjs (server install), then the hubd package's cli. */
export function resolveHubdEntry(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.WOLFD_HUBD_ENTRY || env.WORKERD_HUBD_ENTRY;
  if (fromEnv) return fromEnv;
  const installed = "/opt/wolfpack-hubd/current/hubd.mjs";
  if (existsSync(installed)) return installed;
  return createRequire(import.meta.url).resolve("@wolfpack/hubd/cli");
}

export const startHubdWorkServer: StartWorkServer = ({ ledgerDir }) => spawnWorkServer(resolveHubdEntry(), ledgerDir);
