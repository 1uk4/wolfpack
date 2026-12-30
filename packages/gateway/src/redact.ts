import { checkDepth } from "./depth.js";

export function redactor(key: string) {
  const text = (value: string) => value.split(key).join("[hidden]");
  const deep = (value: unknown, depth = 0): unknown => {
    checkDepth(depth);
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map((v) => deep(v, depth + 1));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), deep(v, depth + 1)]));
  };
  return { text, deep };
}
