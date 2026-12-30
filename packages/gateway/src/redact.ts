import { checkDepth } from "./depth.js";

const UNSEEN = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const ALL_UNSEEN = new RegExp(UNSEEN.source, "gu");

function hide(value: string, key: string, bare: string): string {
  if (!value.replace(ALL_UNSEEN, "").includes(bare)) return value.split(key).join("[hidden]");
  let seen = "";
  const at: number[] = [];
  let index = 0;
  for (const char of value) {
    if (!UNSEEN.test(char)) {
      seen += char;
      for (let i = 0; i < char.length; i++) at.push(index + i);
    }
    index += char.length;
  }
  let out = "";
  let copied = 0;
  for (let found = seen.indexOf(bare); found !== -1; found = seen.indexOf(bare, found + bare.length)) {
    out += `${value.slice(copied, at[found])}[hidden]`;
    copied = at[found + bare.length - 1]! + 1;
  }
  return out + value.slice(copied);
}

export function redactor(key: string) {
  const bare = key.replace(ALL_UNSEEN, "") || key;
  const text = (value: string) => hide(value, key, bare);
  const deep = (value: unknown, depth = 0): unknown => {
    checkDepth(depth);
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map((v) => deep(v, depth + 1));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), deep(v, depth + 1)]));
  };
  return { text, deep };
}
