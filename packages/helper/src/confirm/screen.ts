import { createHash } from "node:crypto";
import { printable } from "../escape.js";
import type { List } from "../list-reply.js";
import { IdSchema, keyCodeOf, type Statement, StatementSchema } from "../statement.js";
import { covers } from "../widen.js";

type Listed = List["changes"][number];
type Block = List["blocks"][number];
type Change = Statement["change"];
type Mode = "off" | "ask" | "allow";

const PROMISE = [
  "No wider access to connections in the helper without confirmation on the computer.",
  "This only protects when the wolf's account has no administrator rights.",
];
export const MARKED = "Not protected (this key was readable by the wolf)";
const MODE: Record<Mode, string> = { off: "Off", ask: "Ask first", allow: "Allow" };

const ascii = (text: string) => printable(text).replace(/[^ -~]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
export const quoted = (text: string) => `"${ascii(text)}"`;
export const addressLines = (address: string) => [`Address: ${quoted(address)}`, `Connects to: ${quoted(new URL(address).href)}`];
const utc = (time: number) => new Date(time).toISOString();
const blockText = (b: Block) => `${quoted(b.service)} ${b.tool === undefined ? "(all tools)" : quoted(b.tool)}`;

function readStatement(text: string): { id: string | undefined; statement?: Statement } {
  try {
    const value = JSON.parse(text) as { changeId?: unknown } | null;
    const statement = StatementSchema.safeParse(value).data;
    return statement ? { id: statement.changeId, statement } : { id: IdSchema.safeParse(value?.changeId).data };
  } catch {
    return { id: undefined };
  }
}

export const waitingChanges = (list: List) => list.changes.map((listed) => ({ listed, ...readStatement(listed.statement) }));

export const unreadable = (id: string | undefined): string =>
  `This change cannot be read, so it cannot be confirmed.${id === undefined ? "" : ` Reject it with: reject ${id}`}`;

const CONTINUED = "\\ ";
// Anything past ASCII may take two columns.
const columnsOf = (char: string) => (char.codePointAt(0)! < 0x7f ? 1 : 2);

/** Broken here, so that the terminal never starts a line with the rest of a long name. */
export function wrap(line: string, width: number): string[] {
  const chars = [...line];
  const lines: string[] = [];
  let from = 0;
  do {
    const prefix = lines.length ? CONTINUED : "";
    let to = from;
    for (let used = prefix.length; to < chars.length && used + columnsOf(chars[to]!) <= width; to++) used += columnsOf(chars[to]!);
    const space = to < chars.length ? chars.lastIndexOf(" ", to - 1) : -1;
    if (space > from + (to - from) / 2) to = space + 1;
    lines.push(prefix + chars.slice(from, to).join(""));
    from = to;
  } while (from < chars.length);
  return lines;
}

export function summary({ changeId, user, change, expiresAt }: Statement): string {
  const about = "service" in change ? `service ${quoted(change.service)}` : "all users";
  return `${printable(changeId)}  user ${quoted(user)}  ${about}  ${change.kind}  expires ${utc(expiresAt)}`;
}

const definitionOf = (rule: { mode: Mode; definition?: string | undefined } | undefined) => (rule && rule.mode !== "off" ? rule.definition : undefined);

const RANK: Record<Mode, number> = { off: 0, ask: 1, allow: 2 };
const section = (title: string, lines: string[]) => (lines.length ? [`${title} (${lines.length}):`, ...lines] : []);
const askFirstThenAllow = (tools: { mode: Mode; line: string }[]) => tools.sort((a, b) => RANK[a.mode] - RANK[b.mode]).map((t) => t.line);
const namesOf = (service: string, connection?: { kind: string; address: string }) =>
  connection ? [service, connection.kind, new URL(connection.address).origin] : [service];

function rulesLines(listed: Listed, change: Extract<Change, { kind: "rules" }>, blocks: Block[]) {
  const before = new Map((listed.tools ?? []).map((r) => [r.tool, r]));
  const wanted = [...new Map(change.rules.map((r) => [r.tool, r])).values()];
  const names = namesOf(change.service, listed.connection);
  const asked: string[] = [];
  const others: string[] = [];
  const gaining: { mode: Mode; line: string }[] = [];
  let waiting = 0;
  for (const rule of wanted) {
    const had = before.get(rule.tool);
    const blocked = had ? had.blocked : blocks.some((b) => names.includes(b.service) && (b.tool === undefined || b.tool === rule.tool));
    const old = !had ? "Not listed" : had.blocked ? "Off (blocked)" : MODE[had.mode];
    const redefined = rule.mode !== "off" && rule.definition !== definitionOf(had);
    const still = blocked && rule.mode !== "off" ? " (still blocked)" : "";
    if (rule.mode === "ask" && (had?.mode !== "ask" || redefined)) asked.push(rule.tool);
    const rises = rule.mode !== "off" && (RANK[rule.mode] > RANK[had?.mode ?? "off"] || redefined);
    const line = `  ${quoted(rule.tool)}: ${old} -> ${MODE[rule.mode]}${still}${redefined ? "  (new definition)" : ""}`;
    if (rises && !blocked) gaining.push({ mode: rule.mode, line });
    else others.push(line);
    if (rises && blocked) waiting++;
  }
  const later = waiting ? ` (${waiting} more once the block is removed)` : "";
  return {
    lines: section("Tools without new access", others),
    warnings: asked.map((tool) => `WARNING: Whoever has your owner login can approve calls to this tool: ${quoted(tool)}`),
    gaining: section("Tools that gain access", askFirstThenAllow(gaining)),
    note: [],
    count: `${gaining.length} of ${wanted.length} tools gain access${later}`,
  };
}

function keyLines(listed: Listed, change: Extract<Change, { kind: "key" }>, blocks: Block[]) {
  const { service, serviceKind, address, header, privateOrigin, sealedSha256 } = change;
  const before = listed.connection;
  const was = (now: string | undefined, old: string | undefined) => (before && now !== old ? [`  Was: ${old === undefined ? "none" : quoted(old)}`] : []);
  const lines = [
    ...(before ? [] : ["New connection"]),
    `Service: ${quoted(service)}  (kind ${quoted(serviceKind)})`,
    ...was(serviceKind, before?.kind),
    `Address: ${quoted(address)}`,
    ...was(address, before?.address),
    `Connects to: ${quoted(new URL(address).href)}`,
    `Header: ${quoted(header)}`,
    ...was(header, before?.header),
    ...(privateOrigin === undefined && before?.privateOrigin === undefined
      ? []
      : [`Private address: ${privateOrigin === undefined ? "none" : quoted(privateOrigin)}`, ...was(privateOrigin, before?.privateOrigin)]),
    `Key code: ${keyCodeOf(sealedSha256)}`,
    ...(listed.marked ? [MARKED] : []),
  ];
  const warnings: string[] = [];
  const tools = listed.tools ?? [];
  const none = { lines, warnings, gaining: [], note: [] };
  if (!before) return { ...none, count: "New connection: no tools are allowed yet" };
  const moved = before.kind !== serviceKind || before.address !== address || before.header !== header || before.privateOrigin !== privateOrigin;
  if (moved) lines.push("The connection moves: every tool of this service goes Off, and rules waiting for it are dropped.");
  else lines.push("New key for the same connection: every tool keeps its mode.");
  lines.push(`Tools (${tools.length}):`);
  for (const rule of tools) {
    const old = rule.blocked ? "Off (blocked)" : MODE[rule.mode];
    lines.push(`  ${quoted(rule.tool)}: ${old} -> ${moved ? "Off" : old}`);
  }
  const old = namesOf(service, before);
  const now = namesOf(service, { kind: serviceKind, address });
  for (const block of blocks)
    if (old.includes(block.service) && !now.includes(block.service))
      warnings.push(`WARNING: This block no longer covers ${quoted(service)} after the change: ${blockText(block)}`);
  if (moved) return { ...none, count: "New key: every tool of this service goes Off" };
  const using = tools.filter((r) => !r.blocked && r.mode !== "off").length;
  return {
    ...none,
    note: ["WARNING: Tools already allowed will use the account this key belongs to. Confirm only if you just entered this key yourself."],
    count: `New key: ${using} ${using === 1 ? "tool" : "tools"} will use it`,
  };
}

function blocksLines(change: Extract<Change, { kind: "blocks" }>, blocks: Block[], released: NonNullable<Listed["released"]>) {
  const where = ({ user, service }: (typeof released)[number]) => `user ${quoted(user)}, service ${quoted(service)}`;
  const tools = askFirstThenAllow(released.map((r) => ({ mode: r.mode, line: `  ${where(r)}, tool ${quoted(r.tool)}: ${MODE[r.mode]}` })));
  const asking = released.filter((r) => r.mode === "ask");
  const gone = blocks.filter((old) => !change.blocks.some((block) => covers(block, old)));
  const list = (label: string, of: Block[]) => [label, ...(of.length ? of.map((b) => `  ${blockText(b)}`) : ["  (none)"])];
  return {
    lines: ["This changes the blocks for every user.", ...list("Blocks removed or narrowed:", gone), ...list("Blocks after this change:", change.blocks)],
    gaining: [`Tools released (${tools.length}):`, ...tools],
    note: [],
    count: `${tools.length} tools gain access`,
    warnings: asking.map((r) => `WARNING: Whoever has your owner login can approve calls to this tool: ${quoted(r.tool)} (${where(r)})`),
  };
}

export interface Screen {
  lines: string[];
  sha256: string;
}

/** Undefined for a kind this program cannot show, which therefore cannot be confirmed here. */
export function screenOf(list: List, listed: Listed, statement: Statement, adminLines: string[]): Screen | undefined {
  const { change, changeId, user, wolves, issuedAt, expiresAt } = statement;
  const body =
    change.kind === "key"
      ? keyLines(listed, change, list.blocks)
      : change.kind === "rules"
        ? rulesLines(listed, change, list.blocks)
        : change.kind === "blocks" && listed.released
          ? blocksLines(change, list.blocks, listed.released)
          : undefined;
  if (!body) return undefined;
  const connection =
    change.kind === "rules" && listed.connection
      ? [
          `Service: ${quoted(change.service)}  (kind ${quoted(listed.connection.kind)})`,
          `Address: ${quoted(listed.connection.address)}`,
          `Connects to: ${quoted(new URL(listed.connection.address).href)}`,
        ]
      : change.kind === "rules"
        ? [`Service: ${quoted(change.service)}`]
        : [];
  const address = change.kind === "key" ? change.address : listed.connection?.address;
  const about =
    "service" in change ? `User ${quoted(user)}, service ${quoted(change.service)}${address === undefined ? "" : `, address ${quoted(address)}`}` : "All users";
  return {
    lines: [
      "Change waiting for your confirmation",
      `Change ID: ${printable(changeId)}`,
      `Linux user: ${quoted(user)}   Wolves: ${wolves.map(quoted).join(", ")}`,
      `Signed: ${utc(issuedAt)}   Expires: ${utc(expiresAt)}`,
      ...connection,
      ...body.lines,
      ...body.warnings,
      ...adminLines,
      ...body.gaining,
      ...PROMISE,
      ...body.note,
      `${about}: ${body.count}`,
    ],
    sha256: createHash("sha256").update(listed.statement).digest("hex"),
  };
}
