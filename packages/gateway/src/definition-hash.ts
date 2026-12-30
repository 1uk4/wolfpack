import { createHash } from "node:crypto";
import { checkDepth } from "./depth.js";

function canonical(value: unknown, depth: number): string {
  checkDepth(depth);
  // JSON would write an infinite number as null.
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const object = value as Record<string, unknown>;
  let fields = "";
  for (const k of Object.keys(object).sort()) {
    const v = object[k];
    if (v !== undefined) fields += `${fields && ","}${JSON.stringify(k)}:${canonical(v, depth + 1)}`;
  }
  return `{${fields}}`;
}

export function definitionHash(definition: unknown): string {
  return createHash("sha256").update(canonical(definition, 0)).digest("hex");
}
