// @ts-expect-error plain .mjs helper, no types
import { queueGateError } from "./scripts/test-queue-gate.mjs";

/** Runs once in the main vitest process: refuse agent runs that bypass `wolfpack run test`. */
export default function setup(): void {
  const msg = queueGateError(process.env);
  if (msg) throw new Error(msg);
}
