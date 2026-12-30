import { checkDepth } from "../depth.js";
import { htmlText } from "./html.js";
import { oneLine } from "./untrusted.js";

interface Part {
  mimeType?: unknown;
  filename?: unknown;
  headers?: unknown;
  body?: { data?: unknown; attachmentId?: unknown };
  parts?: unknown;
}

const SHOWN = ["From", "To", "Cc", "Bcc", "Reply-To", "Date", "Subject", "Message-ID", "In-Reply-To", "References"];
export const SUMMARY_HEADERS = ["From", "To", "Cc", "Bcc", "Date", "Subject", "In-Reply-To"];

const text = (value: unknown) => (typeof value === "string" ? value : "");

function decode(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

export function words(value: string): string {
  return value.replace(/(\?=)\s+(?==\?)/g, "$1").replace(/=\?([\w-]+)\?([bq])\?([^?]*)\?=/gi, (_, charset: string, kind: string, data: string) => {
    if (kind.toLowerCase() === "b") return decode(Buffer.from(data, "base64"), charset);
    const bytes = data.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return decode(Buffer.from(bytes, "latin1"), charset);
  });
}

export function header(part: Part, name: string): string {
  const all = Array.isArray(part.headers) ? (part.headers as { name?: unknown; value?: unknown }[]) : [];
  return text(all.find((h) => text(h?.name).toLowerCase() === name.toLowerCase())?.value);
}

export function headerLines(payload: unknown, names: readonly string[] = SHOWN): string[] {
  const part = (payload ?? {}) as Part;
  return names.flatMap((name) => {
    const value = header(part, name);
    return value ? [`${name}: ${oneLine(words(value))}`] : [];
  });
}

export function bodyText(payload: unknown): string {
  const plain: string[] = [];
  const html: string[] = [];
  const notes: string[] = [];
  const walk = (raw: unknown, depth: number) => {
    checkDepth(depth);
    const part = (raw ?? {}) as Part;
    const type = text(part.mimeType).toLowerCase();
    const name = text(part.filename);
    if (name) return void notes.push(`[attachment, not fetched: ${oneLine(name)}]`);
    if (Array.isArray(part.parts)) return part.parts.forEach((child) => walk(child, depth + 1));
    if (type !== "text/plain" && type !== "text/html") return void notes.push(`[${oneLine(type) || "unknown content"} left out]`);
    if (typeof part.body?.data !== "string") {
      if (part.body?.attachmentId !== undefined) notes.push("[a large text part, not fetched]");
      return;
    }
    const charset = /charset="?([\w-]+)/i.exec(header(part, "Content-Type"))?.[1] ?? "utf-8";
    const decoded = decode(Buffer.from(part.body.data, "base64url"), charset);
    if (type === "text/plain") plain.push(decoded);
    else html.push(htmlText(decoded));
  };
  walk(payload, 0);
  return [...(plain.length ? plain : html), ...notes].join("\n");
}
