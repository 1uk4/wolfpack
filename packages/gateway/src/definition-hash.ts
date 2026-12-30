import { createHash } from "node:crypto";
import { checkDepth } from "./depth.js";

function canonical(value: unknown, depth: number): string {
  checkDepth(depth);
  // JSON would write an infinite number as null.
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const fields = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v, depth + 1)}`);
  return `{${fields.join(",")}}`;
}

export function definitionHash(definition: unknown): string {
  return createHash("sha256").update(canonical(definition, 0)).digest("hex");
}
