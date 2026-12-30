import { GatewayError } from "./errors.js";

/** Service data is walked recursively, so its nesting is bounded well below what would exhaust the stack. */
export function checkDepth(depth: number): void {
  if (depth > 200) throw new GatewayError("too_large", "the service's data is nested too deeply");
}
