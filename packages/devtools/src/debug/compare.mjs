import { createHash } from "node:crypto";

const STILL = { patient: 12_000, quick: 3000 };
const LIMIT = 90_000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const hashOf = (items) => createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 16);

const shownIn = (page) =>
  page.evaluate(() => {
    const column = document.querySelector('[data-testid="transcript-column"]');
    const sent = [...(column?.querySelectorAll('[data-testid="user-message-text"]') ?? [])];
    return { all: column?.textContent ?? "", sent: sent.map((e) => e.textContent) };
  });

function partsOf(texts, tags) {
  const ours = new RegExp(`(?:${tags.join("|")})-\\d+`, "g");
  const command = new RegExp(`!say \\d+ (${tags.join("|")})(?![a-z0-9])`, "g");
  return {
    "reply-words": [...texts.replies.matchAll(ours)].map((m) => m[0]),
    "sent-messages": [...texts.sent.matchAll(command)].map((m) => m[1]),
  };
}

export async function compareView({ page, stack }, { tags, patient }) {
  const still = patient ? STILL.patient : STILL.quick;
  const until = Date.now() + LIMIT;
  let last;
  let since = Date.now();
  while (Date.now() < until && Date.now() - since < still) {
    const now = JSON.stringify(await shownIn(page));
    if (now !== last) since = Date.now();
    last = now;
    await pause(500);
  }
  const view = JSON.parse(last);
  const { messages } = await stack.thread("w1/home");
  const text = (role) =>
    messages
      .filter((m) => m.role === role)
      .map((m) => m.text)
      .join("\n");
  const recorded = partsOf({ replies: text("assistant"), sent: text("user") }, tags);
  const shown = partsOf({ replies: view.all, sent: view.sent.join("\n") }, tags);
  return Object.entries(recorded).map(([part, record]) => {
    const seen = shown[part];
    const stage = !record.length ? "nothing-recorded" : hashOf(seen) === hashOf(record) ? "same" : "differs";
    const fact = (name, items) => ({ t: Date.now(), src: "console", kind: "count", name, ids: { item: part, seq: items.length, msg: hashOf(items) } });
    stack.mark(fact("view.shown", seen));
    stack.mark(fact("view.record", record));
    stack.mark({ t: Date.now(), src: "console", kind: "count", name: "view.compare", ids: { item: part }, tags: { stage } });
    return { part, result: stage, shown: seen.length, recorded: record.length };
  });
}
