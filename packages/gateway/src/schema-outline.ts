import { boundedCopy, bytes, fetchable, isNode, join, lookup, MAX_PATH_BYTES, own, pretty, printable } from "./schema-tree.js";
export interface Delivery {
  full: string[];
  outlined: string[];
  page?: { path: string; page: number; pages: number; complete: { full: string[]; outlined: string[] } };
}

export type Described = { ok: true; text: string; delivered: Delivery } | { ok: false; text: string };
const MIN_BYTES = 6000;
const MAX_LINES = 1900;
const NOTICE_BYTES = 2000;
const NOTICE_LINES = 10;

interface Room {
  bytes: number;
  lines: number;
}

interface Entry {
  short: string;
  long?: string;
  path: string;
}

const lines = (text: string): number => text.split("\n").length;
const fits = (text: string, room: Room): boolean => bytes(text) <= room.bytes && lines(text) <= room.lines;
const clip = (text: string, length: number): string => {
  const points = Array.from(printable(text.slice(0, length * 3)).replaceAll("\n", " "));
  return points.length > length ? `${points.slice(0, length).join("")}…` : points.join("");
};

function kind(value: unknown): string {
  if (Array.isArray(value)) return `list of ${value.length}`;
  if (!isNode(value)) return value === null ? "null" : typeof value;
  const type = own(value, "type");
  if (typeof type === "string") return clip(type, 40);
  if (typeof own(value, "$ref") === "string") return `$ref ${clip(own(value, "$ref") as string, 60)}`;
  const union = ["anyOf", "oneOf", "allOf"].find((key) => Array.isArray(own(value, key)));
  if (union) return `${union} of ${(own(value, union) as unknown[]).length}`;
  if (Array.isArray(type)) return clip(type.join(" or "), 40);
  return "object";
}

const childPath = (path: string, name: string): string | undefined => (name.length > MAX_PATH_BYTES ? undefined : join(path, name));

const prettyWithin = (value: unknown, max: number): string | undefined => (JSON.stringify(value).length > max ? undefined : pretty(value));

function entry(name: string, value: unknown, path: string | undefined, required: boolean, max: number): Entry {
  const description = own(value, "description");
  const label = `- ${pretty(clip(name, 80))} (${kind(value)}${required ? ", required" : ""})${typeof description === "string" ? `: ${clip(description, 120)}` : ""}`;
  if (path === undefined || !fetchable(path)) return { short: `${label}\n  left out: its name is too long to fetch`, path: "" };
  const json = prettyWithin(value, max);
  if (json === undefined) return { short: `${label}\n  left out: path "${path}", ${bytes(JSON.stringify(value))} bytes`, path };
  const long = `${label}\n  path "${path}" in full:\n${json.replace(/^/gm, "  ")}`;
  if (typeof value !== "object" && bytes(json) <= 200) return { short: long, long, path };
  return { short: `${label}\n  left out: path "${path}", ${bytes(json)} bytes`, long, path };
}

function entries(value: object, path: string, max: number): Entry[] {
  const properties = own(value, "properties");
  const required = own(value, "required");
  const needed = new Set(Array.isArray(required) ? required : []);
  const named = isNode(properties)
    ? Object.entries(properties).map(([name, child]) => entry(name, child, childPath(join(path, "properties"), name), needed.has(name), max))
    : [];
  const rest = Object.entries(value)
    .filter(([key]) => !(key === "properties" && isNode(properties)))
    .map(([key, child]) => entry(key, child, childPath(path, key), false, max));
  return [...named, ...rest];
}
function paginate(all: Entry[], room: Room): { text: string; full: string[] }[] {
  const pages: Entry[][] = [[]];
  let used = { bytes: 0, lines: 0 };
  for (const item of all) {
    const size = { bytes: bytes(item.short) + 1, lines: lines(item.short) };
    if (pages.at(-1)!.length > 0 && (used.bytes + size.bytes > room.bytes || used.lines + size.lines > room.lines)) {
      pages.push([]);
      used = { bytes: 0, lines: 0 };
    }
    pages.at(-1)!.push(item);
    used = { bytes: used.bytes + size.bytes, lines: used.lines + size.lines };
  }
  return pages.map((page) => {
    const shown = page.map((item) => item.short);
    const spare = { ...room };
    for (const text of shown) {
      spare.bytes -= bytes(text) + 1;
      spare.lines -= lines(text);
    }
    const bySize = page.map((item, index) => ({ item, index, size: bytes(item.long ?? "") })).sort((a, b) => a.size - b.size);
    for (const { item, index } of bySize) {
      if (item.long === undefined || item.long === item.short) continue;
      const more = { bytes: bytes(item.long) - bytes(item.short), lines: lines(item.long) - lines(item.short) };
      if (more.bytes > spare.bytes || more.lines > spare.lines) continue;
      shown[index] = item.long;
      spare.bytes -= more.bytes;
      spare.lines -= more.lines;
    }
    return { text: shown.join("\n"), full: page.flatMap((item, i) => (item.long !== undefined && shown[i] === item.long ? [item.path] : [])) };
  });
}

function chunks(text: string, room: Room): string[] {
  const out: string[] = [];
  let start = 0;
  let used = 0;
  let count = 1;
  for (let at = 0; at < text.length;) {
    const point = text.codePointAt(at)!;
    const width = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    const newline = point === 10;
    if (used + width > room.bytes || (newline && count >= room.lines)) {
      out.push(text.slice(start, at));
      start = at;
      used = 0;
      count = 1;
    }
    used += width;
    if (newline) count++;
    at += point > 0xffff ? 2 : 1;
  }
  out.push(text.slice(start));
  return out;
}

function render(value: unknown, path: string, page: number | undefined, room: Room): Described {
  const label = path === "" ? "the schema" : `path "${path}"`;
  const shown = typeof value === "string" ? printable(value) : prettyWithin(value, room.bytes);
  const whole = `In full, ${label}:\n${shown}`;
  if (shown !== undefined && (page ?? 1) === 1 && fits(whole, room)) return { ok: true, text: whole, delivered: { full: [path], outlined: [] } };

  const inner = { bytes: room.bytes - NOTICE_BYTES, lines: room.lines - NOTICE_LINES };
  const isText = typeof value !== "object" || value === null;
  const parts = isText
    ? chunks(printable(String(value)), inner).map((text) => ({ text, full: [] as string[] }))
    : paginate(entries(value, path, room.bytes), inner);
  const number = page ?? 1;
  const part = parts[number - 1];
  if (!part) return { ok: false, text: `${label} has parts 1 to ${parts.length} only.` };

  const complete = isText
    ? { full: [path], outlined: [] }
    : { full: [], outlined: isNode(own(value, "properties")) ? [path, join(path, "properties")] : [path] };
  const paged = parts.length > 1;
  const notice = [
    isText
      ? `Text of ${label}, too big to show at once.`
      : `Outline of ${label}: too big to show at once. To read a part that is left out, ask again with its path. A "$ref": "#/x" is read with path "/x".`,
    ...(paged ? [`Part ${number} of ${parts.length}. Read every part: path "${path}#1" to "${path}#${parts.length}".`] : []),
  ].join("\n");
  return {
    ok: true,
    text: `${notice}\n${part.text}`,
    delivered: {
      full: part.full,
      outlined: paged ? [] : complete.outlined,
      ...(paged ? { page: { path, page: number, pages: parts.length, complete } } : {}),
    },
  };
}

function unknownPath(schema: unknown, path: string, maxBytes: number): Described {
  let base = path.startsWith("/") ? path : "";
  while (base !== "" && !lookup(schema, base).found) base = base.slice(0, base.lastIndexOf("/"));
  const under = lookup(schema, base).value;
  let text = `No part at path ${pretty(clip(path, 200))}. Paths under "${fetchable(base) ? base : ""}" include:\n- "description"`;
  for (const key of typeof under === "object" && under !== null ? Object.keys(under).slice(0, 40) : []) {
    const child = childPath(base, key);
    if (child === undefined) continue;
    const line = `\n- "${child}"`;
    if (bytes(text) + bytes(line) <= maxBytes) text += line;
  }
  return { ok: false, text };
}
export function describeSchema(definition: unknown, { path = "", maxBytes }: { path?: string; maxBytes: number }): Described {
  if (!(maxBytes >= MIN_BYTES)) throw new RangeError(`maxBytes must be at least ${MIN_BYTES}`);
  const schema = boundedCopy(own(definition, "inputSchema") ?? {});
  const raw = own(definition, "description");
  const description = typeof raw === "string" ? printable(raw) : "";
  const asked = /^(.*?)(?:#(\d{1,6}))?$/s.exec(path.replace(/^#(?=\/)/, ""))!;
  const [, target = "", number] = asked;
  const page = number === undefined ? undefined : Number(number);
  const room = { bytes: maxBytes, lines: MAX_LINES };

  if (target === "description") return render(description, target, page, room);
  if (target !== "") {
    const { found, value } = lookup(schema, target);
    return found && fetchable(target) ? render(value, target, page, room) : unknownPath(schema, target, maxBytes);
  }

  const block = description === "" ? "" : `Tool description:\n${description}\n`;
  const json = prettyWithin(schema, room.bytes);
  const everything = `${block}Input schema:\n${json}`;
  if (json !== undefined && (page ?? 1) === 1 && fits(everything, room))
    return { ok: true, text: everything, delivered: { full: ["", "description"], outlined: [] } };

  const inline = bytes(block) <= maxBytes / 4 && lines(block) <= MAX_LINES / 4;
  const head = inline ? block : `Tool description starts: ${clip(description, 200)}\n  left out: path "description", ${bytes(description)} bytes\n`;
  const out = render(schema, "", page, { bytes: room.bytes - bytes(head), lines: room.lines - lines(head) });
  if (!out.ok || (page ?? 1) > 1) return out;
  const full = inline ? [...out.delivered.full, "description"] : out.delivered.full;
  return { ok: true, text: head + out.text, delivered: { ...out.delivered, full } };
}
