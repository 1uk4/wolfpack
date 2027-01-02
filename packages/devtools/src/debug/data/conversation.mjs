import { text, words } from "./words.mjs";

const KB = 1024;
const CONTEXT_BYTES = 200 * KB;
const MODEL = { api: "scripted", provider: "scripted", model: "scripted-1" };
const USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function turn(seed, t, size, bytes, at) {
  const say = (content, stopReason) => ({ kind: "pi.assistant", model: [{ role: "assistant", content, ...MODEL, usage: USAGE, stopReason, timestamp: at }] });
  const user = { kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: text(seed + t, bytes * 0.05) }], timestamp: at }] };
  if (size < 4) return [user, say([{ type: "text", text: text(seed + t + 1, bytes * 0.95) }], "stop")].slice(0, size);
  const id = `made-${seed}-${t}`;
  const result = { role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text: text(seed + t + 2, bytes * 0.85) }], isError: false, timestamp: at };
  return [
    user,
    say([{ type: "toolCall", id, name: "read", arguments: { path: `made/${words(seed, 1)}-${t}.txt` } }], "toolUse"),
    { kind: "pi.tool-result", model: [result], data: { diagnostics: [] } },
    say([{ type: "text", text: text(seed + t + 1, bytes * 0.1) }], "stop"),
  ];
}

export function turns({ seed, entries, bytes, big = [] }, now) {
  const count = Math.ceil(entries / 4);
  const out = [];
  let left = entries;
  for (let t = 0; t < count; t++) {
    const size = Math.min(4, left);
    left -= size;
    out.push(turn(seed, t, size, (bytes / entries) * size, now - (count - t) * 60_000));
  }
  big.forEach((mb, i) => {
    const t = out.length - 4 - (big.length - i);
    const result = out[t]?.find((e) => e.kind === "pi.tool-result");
    if (result) result.model[0].content[0].text = text(seed + i, mb * KB * KB);
  });
  return out;
}

export async function append(engine, { ctx, kinds }, conversationId, made) {
  let kept = 0;
  let first;
  let lastTurn = 0;
  for (let from = 0; from < made.length; from += 100) {
    await engine.harness.commit(async (tx) => {
      for (const entries of made.slice(from, from + 100)) {
        if (kept > CONTEXT_BYTES) {
          const summary = { role: "user", content: [{ type: "text", text: words(conversationId, 200) }], timestamp: entries[0].model[0].timestamp };
          await tx.appendEntry(conversationId, { kind: kinds.CompactionEntry.kind, head: lastTurn > CONTEXT_BYTES ? "self" : first, model: [summary], data: { reason: "threshold" } });
          kept = 0;
        }
        const ids = [];
        for (const entry of entries) ids.push((await tx.appendEntry(conversationId, entry)).id);
        first = ids[0];
        lastTurn = JSON.stringify(entries).length;
        kept += lastTurn;
      }
    }, ctx);
  }
}
