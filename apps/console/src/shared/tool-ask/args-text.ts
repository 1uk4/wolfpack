import { visible } from "./visible-text";

export interface ArgsPart {
  text: string;
  quoted?: boolean;
}

const TOKEN = /"(?:\\.|[^"\\])*"|[{}[\],:]|[^{}[\],:"\s]+/g;
const MAX_INDENT = 12;
const newline = (depth: number) => `\n${"  ".repeat(Math.min(depth, MAX_INDENT))}`;

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function argsParts(argsJson: string): ArgsPart[] {
  const tokens = isJson(argsJson) ? argsJson.match(TOKEN) : null;
  if (!tokens) return [{ text: visible(argsJson) }];
  const parts: ArgsPart[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const close = t === "{" ? "}" : t === "[" ? "]" : null;
    if (close && tokens[i + 1] === close) {
      parts.push({ text: t + close });
      i++;
    } else if (close) parts.push({ text: t + newline(++depth) });
    else if (t === "}" || t === "]") parts.push({ text: newline(--depth) + t });
    else if (t === ",") parts.push({ text: t + newline(depth) });
    else if (t === ":") parts.push({ text: ": " });
    else if (t.startsWith('"')) {
      const value = (JSON.parse(t) as string).replace(/["\\]/g, "\\$&");
      parts.push({ text: `"${visible(value)}"`, quoted: true });
    } else parts.push({ text: t });
  }
  return parts;
}

export function hasNonAscii(argsJson: string, ...rest: string[]): boolean {
  const strings = (argsJson.match(TOKEN) ?? []).filter((t) => t.startsWith('"') && isJson(t)).map((t) => JSON.parse(t) as string);
  return [argsJson, ...strings, ...rest].some((s) => /[\u{80}-\u{10FFFF}]/u.test(s));
}
