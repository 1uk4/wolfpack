import { checkDepth } from "./depth.js";

const UNSEEN = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const ALL_UNSEEN = new RegExp(UNSEEN.source, "gu");

const PERCENT_OR_PLUS = /%[0-9a-fA-F]{2}|\+/g;
const UNIT = /%[0-9a-fA-F]{2}|[^]/g;
const MIN_ENCODED_BYTES = 8;

type Span = [start: number, end: number];

function base64Parts(secret: Buffer): string[] {
  return [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), secret]).toString("base64");
    const part = encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + secret.length) * 8) / 6));
    return [part, part.replaceAll("+", "-").replaceAll("/", "_")];
  });
}

function* matches(text: string, needle: string): Generator<Span> {
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) yield [at, at + needle.length];
}

function* placed(spans: Iterable<Span>, at: Int32Array): Generator<Span> {
  for (const [start, end] of spans) yield [at[start]!, at[end - 1]! + 1];
}

function positions(value: string): Int32Array {
  const at = new Int32Array(value.length);
  let index = 0;
  let count = 0;
  for (const char of value) {
    if (!UNSEEN.test(char)) for (let i = 0; i < char.length; i++) at[count++] = index + i;
    index += char.length;
  }
  return at;
}

function decodedPositions(text: string, decode: (unit: string) => string) {
  const first = new Int32Array(text.length);
  const last = new Int32Array(text.length);
  let count = 0;
  for (const { 0: unit, index } of text.matchAll(UNIT)) {
    if (!decode(unit)) continue;
    first[count] = index;
    last[count++] = index + unit.length - 1;
  }
  return { first, last };
}

function splice(value: string, spans: Iterable<Span>): string {
  let out = "";
  let copied = 0;
  for (const [start, end] of spans) {
    if (start >= copied) out += `${value.slice(copied, start)}[hidden]`;
    copied = Math.max(copied, end);
  }
  return out + value.slice(copied);
}

export function redactor(key: string) {
  const bare = key.replace(ALL_UNSEEN, "") || key;
  const secret = Buffer.from(key);
  const encodable = secret.length >= MIN_ENCODED_BYTES;
  const base64 = encodable ? [...new Set(base64Parts(secret))] : [];
  const plain = [bare, ...base64];
  const percent = [Buffer.from(bare).toString("latin1"), ...base64];
  const formSpaces = bare !== key && !key.includes("+");

  const decode = (unit: string) => {
    if (unit === "+") return formSpaces ? "" : unit;
    if (unit.length === 1) return unit;
    const byte = Number.parseInt(unit.slice(1), 16);
    return byte <= 0x20 || byte === 0x7f ? "" : String.fromCharCode(byte);
  };

  const text = (value: string): string => {
    if (!key) return value;
    const seen = value.replace(ALL_UNSEEN, "");
    if (!encodable) return seen.includes(bare) ? splice(value, placed(matches(seen, bare), positions(value))) : value.split(key).join("[hidden]");
    const decoded = encodable && (seen.includes("%") || (formSpaces && seen.includes("+"))) ? seen.replace(PERCENT_OR_PLUS, decode) : undefined;
    const direct = plain.flatMap((needle) => [...matches(seen, needle)]);
    const unescaped = decoded === undefined ? [] : percent.flatMap((needle) => [...matches(decoded, needle)]);
    if (!direct.length && !unescaped.length) return value.split(key).join("[hidden]");

    const at = positions(value);
    const spans = [...placed(direct, at)];
    if (unescaped.length) {
      const { first, last } = decodedPositions(seen, decode);
      for (const [start, end] of unescaped) spans.push([at[first[start]!]!, at[last[end - 1]!]! + 1]);
    }
    return splice(
      value,
      spans.sort((a, b) => a[0] - b[0]),
    );
  };
  const deep = (value: unknown, depth = 0): unknown => {
    checkDepth(depth);
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map((v) => deep(v, depth + 1));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), deep(v, depth + 1)]));
  };
  return { text, deep };
}
