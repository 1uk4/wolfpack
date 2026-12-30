import { z } from "zod";
import { GoogleStatus, type Session } from "./api.js";
import { readDraft } from "./draft.js";
import { bodyText, headerLines, SUMMARY_HEADERS } from "./message.js";
import { headerSafe, mailbox, messageId, rawMessage } from "./mime.js";
import { id, tool, type Tool } from "./tool.js";
import { NOTICE, oneLine, quote } from "./untrusted.js";

export const LOCKED_TOOLS = [
  { name: "send_message", title: "Send mail" },
  { name: "reply", title: "Reply" },
  { name: "forward", title: "Forward" },
] as const;

type Json = Record<string, unknown>;

const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.map((v) => (v ?? {}) as Json) : []);
const label = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) ? value : "unknown");

const count = z.int().min(1).max(25).optional();
const pageToken = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,1024}$/)
  .optional();
const nextPage = (answer: Json) => (typeof answer["nextPageToken"] === "string" ? [`More results: pageToken ${label(answer["nextPageToken"])}`] : []);

const summary = (message: Json) =>
  [...headerLines(message["payload"], SUMMARY_HEADERS), ...(typeof message["snippet"] === "string" ? [oneLine(message["snippet"])] : [])].join("\n");

const full = (message: Json) =>
  `Message ${label(message["id"])} (thread ${label(message["threadId"])}):\n${quote([...headerLines(message["payload"]), "", bodyText(message["payload"])].join("\n"))}`;

const mailboxes = z.array(z.string().refine(mailbox, "not a usable email address")).max(100).optional();
const reference = z.string().refine(messageId, "not a Message-ID such as <abc@example.com>");

const draft = z.strictObject({
  to: mailboxes,
  cc: mailboxes,
  bcc: mailboxes,
  subject: z.string().max(500).refine(headerSafe, "no line breaks or control characters"),
  body: z.string().max(200_000),
  threadId: id.optional(),
  inReplyTo: reference.optional(),
  references: z.array(reference).max(100).optional(),
});

const isWholeReply = (args: z.output<typeof draft>) =>
  (args.threadId === undefined) === (args.inReplyTo === undefined) && (args.references === undefined || args.inReplyTo !== undefined);
const REPLY = "a reply needs both threadId and inReplyTo";

async function save(google: Session, args: z.output<typeof draft>, draftId?: string): Promise<string> {
  const stored = draftId === undefined ? undefined : await readDraft(google, draftId);
  const changes = stored?.changes(args) ?? [];
  const threadId = args.threadId ?? stored?.threadId;
  const message = { raw: rawMessage({ ...args, from: stored?.from }), ...(threadId === undefined ? {} : { threadId }) };
  const saved =
    draftId === undefined
      ? await google.send("createDraft", { body: { message } })
      : await google.send("updateDraft", { id: draftId, body: { id: draftId, message } });
  return [`Draft ${label(saved["id"])} saved. It has not been sent.`, ...changes].join("\n");
}

async function listed(google: Session, rows: Json[], read: (rowId: string) => Promise<string>): Promise<string[]> {
  const out: string[] = [];
  let skipped = 0;
  for (const row of rows) {
    try {
      out.push(await read(String(row["id"])));
    } catch (error) {
      if (!(error instanceof GoogleStatus && error.status === 404)) throw error;
      skipped++;
    }
  }
  return skipped ? [...out, `${skipped} skipped: no longer there.`] : out;
}

const page = (rows: string[], answer: Json, none: string) => {
  const next = nextPage(answer);
  return [NOTICE, ...(rows.length ? rows : [next.length ? "Nothing on this page." : none]), ...next].join("\n");
};

export const gmailTools: Tool[] = [
  tool(
    "search_messages",
    "Search mail with a Gmail search query. Shows sender, subject and a snippet of each match.",
    z.strictObject({ query: z.string().max(1000), maxResults: count, pageToken }),
    async ({ query, maxResults = 10, pageToken }, google) => {
      const found = await google.send("searchMessages", { query: { q: query, maxResults, pageToken } });
      const rows = await listed(google, objects(found["messages"]), async (messageId) => {
        const message = await google.send("getMessage", { id: messageId, query: { format: "metadata", metadataHeaders: SUMMARY_HEADERS } });
        return `Message ${label(message["id"])} (thread ${label(message["threadId"])}):\n${quote(summary(message))}`;
      });
      return page(rows, found, "No messages found.");
    },
  ),
  tool("read_message", "Read one mail message. Attachments are named, not fetched.", z.strictObject({ messageId: id }), async (args, google) => {
    const message = await google.send("getMessage", { id: args.messageId, query: { format: "full" } });
    return `${NOTICE}\n${full(message)}`;
  }),
  tool("read_thread", "Read every message of one mail thread.", z.strictObject({ threadId: id }), async ({ threadId }, google) => {
    const thread = await google.send("getThread", { id: threadId, query: { format: "full" } });
    return [NOTICE, ...objects(thread["messages"]).map(full)].join("\n");
  }),
  tool("list_drafts", "List saved mail drafts.", z.strictObject({ maxResults: count, pageToken }), async ({ maxResults = 10, pageToken }, google) => {
    const found = await google.send("listDrafts", { query: { maxResults, pageToken } });
    const rows = await listed(google, objects(found["drafts"]), async (draftId) => {
      const one = await google.send("getDraft", { id: draftId, query: { format: "metadata" } });
      const message = (one["message"] ?? {}) as Json;
      return `Draft ${label(one["id"])} (thread ${label(message["threadId"])}):\n${quote(summary(message))}`;
    });
    return page(rows, found, "No drafts.");
  }),
  tool(
    "create_draft",
    "Save a plain text mail draft; nothing is sent. For a reply give threadId, the Message-ID being answered as inReplyTo and its References plus that id as references; the subject must match the thread's (Re: is fine) or the draft leaves the thread.",
    draft.refine(isWholeReply, REPLY),
    (args, google) => save(google, args),
  ),
  tool(
    "update_draft",
    "Replace a saved plain text draft; nothing is sent. Give every To, Cc, Bcc and reply header it should keep: the call is refused if one it has is left out, if Bcc gains an address, or if it has attachments or other than plain text. If you leave one out, the refusal shows their current values; read_thread and list_drafts show To, Cc, Bcc and In-Reply-To too. The result lists the recipients and what changed.",
    draft.extend({ draftId: id }).refine(isWholeReply, REPLY),
    ({ draftId, ...args }, google) => save(google, args, draftId),
  ),
];
