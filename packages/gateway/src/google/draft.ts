import { checkDepth } from "../depth.js";
import { GatewayError } from "../errors.js";
import type { Session } from "./api.js";
import { header, headerLines, words } from "./message.js";
import { addresses, bareAddress, entries, fromHeader, hasComment, hasName, readable } from "./mime.js";
import { NOTICE, oneLine, quote } from "./untrusted.js";

interface Part {
  mimeType?: unknown;
  filename?: unknown;
  parts?: unknown;
}

interface Replacement {
  to?: string[] | undefined;
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
  subject: string;
  threadId?: string | undefined;
  inReplyTo?: string | undefined;
  references?: string[] | undefined;
}

export interface Stored {
  from: string | undefined;
  threadId: string | undefined;
  changes(next: Replacement): string[];
}

const nothingChanged = (why: string, kind: GatewayError["kind"] = "refused") => new GatewayError(kind, `${why}, so nothing was changed`);

function otherParts(raw: unknown, depth: number): string[] {
  checkDepth(depth);
  const part = (raw ?? {}) as Part;
  const type = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
  if (typeof part.filename === "string" && part.filename) return [`attachment: ${oneLine(words(part.filename))}`];
  if ((type === "multipart/mixed" || type === "multipart/alternative") && Array.isArray(part.parts)) {
    return part.parts.flatMap((child) => otherParts(child, depth + 1));
  }
  return type === "text/plain" ? [] : [`part of type: ${oneLine(type) || "unknown"}`];
}

const FIELDS = [
  ["To", "to"],
  ["Cc", "cc"],
  ["Bcc", "bcc"],
] as const;

const SINGLE = ["To", "Cc", "Bcc", "From", "Reply-To", "In-Reply-To", "References"];

function checkHeaders(payload: { headers?: unknown }): void {
  const names = (payload.headers as { name?: unknown }[]).map((h) => String(h?.name).toLowerCase());
  const twice = SINGLE.find((name) => names.indexOf(name.toLowerCase()) !== names.lastIndexOf(name.toLowerCase()));
  if (twice) throw nothingChanged(`the draft has more than one ${twice} header`);
  for (const name of ["To", "Cc", "Bcc", "From"]) {
    const value = header(payload, name);
    if (hasComment(value)) throw nothingChanged(`the draft's ${name} has a comment, which replacing it would lose`);
    const found = entries(value);
    if (!found.every(readable)) throw nothingChanged(`the draft's ${name} has an entry that cannot be read as an address`);
    if (name === "From" && found.length > 1) throw nothingChanged("the draft's From has more than one address");
  }
}

function leftOut(payload: unknown, missing: string[], threadId: string | undefined): GatewayError {
  const reply = missing.includes("In-Reply-To") || missing.includes("References");
  const names = [...FIELDS.map(([name]) => name).filter((name) => missing.includes(name)), ...(reply ? ["In-Reply-To", "References"] : [])];
  const values = [...headerLines(payload, names), ...(reply && threadId ? [`threadId: ${oneLine(threadId)}`] : [])];
  const why = `the draft has ${missing.join(", ")}, which this call leaves out, so nothing was changed`;
  return new GatewayError("refused", `${why}. Its current values follow. ${NOTICE}\n${quote(values.join("\n"))}`);
}

function namesDropped(had: string[], next: string[]): string[] {
  const before = had.flatMap(entries).filter(hasName);
  const after = next.flatMap(entries);
  const dropped = before
    .map((entry) => entry.address)
    .filter((address) => {
      const kept = after.filter((entry) => same(entry.address) === same(address));
      return kept.length > 0 && !kept.some(hasName);
    });
  return dropped.length ? [`Display name dropped for ${named([...new Set(dropped)])}`] : [];
}

const same = (address: string) => address.toLowerCase();
const listedIn = (list: string[], address: string) => list.some((one) => same(one) === same(address));
const named = (list: string[]) => list.map((a) => (bareAddress(a) ? a : "an address that could not be read")).join(", ");

export async function readDraft(google: Session, draftId: string): Promise<Stored> {
  let draft;
  try {
    draft = await google.send("getDraft", { id: draftId, query: { format: "full" } });
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    throw new GatewayError(error.kind, `the draft could not be read, so nothing was changed: ${error.message}`);
  }
  const message = (draft["message"] ?? {}) as { threadId?: unknown; payload?: { headers?: unknown } };
  const payload = message.payload;
  if (draft["id"] !== draftId || !payload || !Array.isArray(payload.headers)) throw nothingChanged("the draft could not be read in full");
  const lost = otherParts(payload, 0);
  if (lost.length) {
    const why = "replacing the draft would lose attachments or parts that are not plain text, so nothing was changed; create a new draft instead";
    throw new GatewayError("refused", `${why}. They are listed below. ${NOTICE}\n${quote(lost.join("\n"))}`);
  }
  checkHeaders(payload);
  if (header(payload, "Reply-To")) throw nothingChanged("replacing the draft would lose its Reply-To; create a new draft instead");

  const givenFrom = header(payload, "From");
  const from = givenFrom ? fromHeader(givenFrom) : undefined;
  if (givenFrom && !from) throw nothingChanged("replacing the draft would lose its From; create a new draft instead");
  const threadId = typeof message.threadId === "string" ? message.threadId : undefined;
  const had = { to: header(payload, "To"), cc: header(payload, "Cc"), bcc: header(payload, "Bcc") };
  const inReplyTo = header(payload, "In-Reply-To");
  const references = header(payload, "References").split(/\s+/).filter(Boolean);
  const subject = words(header(payload, "Subject"));

  return {
    from,
    threadId,
    changes(next) {
      const missing: string[] = FIELDS.filter(([name, key]) => had[key] && !next[key]?.length).map(([name]) => name);
      if (inReplyTo && !next.inReplyTo) missing.push("In-Reply-To", "the thread");
      else if (references.length && !next.inReplyTo) missing.push("References");
      else if (next.inReplyTo) {
        const kept = next.references?.length ? next.references : [next.inReplyTo];
        if (!references.every((r) => kept.includes(r))) missing.push("References");
      }
      if (missing.length) throw leftOut(payload, missing, threadId);
      const added = (next.bcc ?? []).flatMap(addresses).filter((a) => !listedIn(addresses(had.bcc), a));
      if (added.length) throw nothingChanged(`Bcc can only keep addresses already on the draft, not add ${named(added)}`);
      const recipients = FIELDS.map(([name, key]) => {
        const before = addresses(had[key]);
        const after = (next[key] ?? []).flatMap(addresses);
        const notes = [
          ["added", after.filter((a) => !listedIn(before, a))],
          ["removed", before.filter((a) => !listedIn(after, a))],
        ] as const;
        const said = notes.flatMap(([what, list]) => (list.length ? [`${what} ${named(list)}`] : []));
        return `${name}: ${named(after) || "none"}${said.length ? ` (${said.join("; ")})` : ""}`;
      });
      const moved = next.threadId !== undefined && next.threadId !== threadId;
      return [
        ...recipients,
        ...namesDropped(
          FIELDS.map(([, key]) => had[key]),
          FIELDS.flatMap(([, key]) => next[key] ?? []),
        ),
        `Subject: ${subject === next.subject ? "unchanged" : "changed"}`,
        "Body: replaced",
        ...(moved ? [`Thread: moved to ${next.threadId}`] : []),
      ];
    },
  };
}
