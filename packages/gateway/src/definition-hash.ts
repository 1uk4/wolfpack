import { createHash } from "node:crypto";
import { checkDepth } from "./depth.js";
import { GatewayError } from "./errors.js";

function canonical(value: unknown, depth: number): string {
  checkDepth(depth);
  // JSON parsing has already rounded these, so different definitions would hash alike.
  if (typeof value === "number" && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
    throw new GatewayError("server_error", "the service's data has a number too large to compare");
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const fields = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v, depth + 1)}`);
  return `{${fields.join(",")}}`;
}

/** Throws `GatewayError` for a definition that cannot be hashed faithfully. */
export function definitionHash(definition: unknown): string {
  return createHash("sha256").update(canonical(definition, 0)).digest("hex");
}
