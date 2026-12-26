/**
 * What the observer reads of a session branch: conversation messages only
 * (user / assistant / tool results). Extension-injected `custom_message`
 * entries (subagent reports, status, notifications) are not read; the
 * orchestrator relays what matters in its own words.
 */
const SUBAGENT_TOOLS = new Set(["subagent", "subagent_message", "subagent_merge", "subagent_stop", "subagents_list"]);
// A delivered subagent report keeps no customType/details in the durable entries (captured from wolf howler's session
// store: it is a plain `user` message), so only its text identifies it: the leading line, or the trailing delivery tag.
const SUBAGENT_LEAD = /^Sub-agent "[^"\n]+" (?:completed|failed|stopped|error|merge:)/;
const SUBAGENT_TRAILER = /\n\[delivery sub-[0-9a-f]+\.[0-9a-f]+\]\s*$/;

function isSubagentReport(msg: any): boolean {
  if (msg.role !== "user") return false;
  const text =
    typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .filter((b: any) => b?.type === "text")
            .map((b: any) => b.text)
            .join("\n")
        : "";
  return SUBAGENT_LEAD.test(text) || SUBAGENT_TRAILER.test(text);
}

export function serializeBranchEntries(
  entries: any[],
  opts: { tools?: boolean; excludeSubagentTraffic?: boolean } = {},
): Array<{ id: string; text: string; tokens: number }> {
  // `tools` (the durable observer only): also read pi-ai's `toolCall` blocks and `toolResult` messages.
  // Pi's own path leaves it off and its output is unchanged.
  const withTools = opts.tools === true;
  const chunks: Array<{ id: string; text: string; tokens: number }> = [];
  // `excludeSubagentTraffic` (memory.subagentMemory on): subagents record their own observations, so the
  // orchestrator skips delivered reports and the results of its subagent tool calls. Its own calls stay.
  const skipSub = opts.excludeSubagentTraffic === true;
  const subCallIds = new Set<string>();

  for (const entry of entries) {
    // Pi session entries: { type: "message", message: { role, content, ... } }
    // Also: "custom", "compaction", "model_change", "thinking_level_change", etc.
    if (entry.type !== "message") continue;

    const msg = entry.message;
    if (!msg) continue;

    const role: string = msg.role ?? "unknown";
    let text = "";

    if (skipSub) {
      if (Array.isArray(msg.content)) {
        for (const b of msg.content) {
          if ((b?.type === "toolCall" || b?.type === "tool_use") && SUBAGENT_TOOLS.has(b.name) && b.id) subCallIds.add(b.id);
        }
      }
      if (isSubagentReport(msg)) continue;
      if ((role === "toolResult" || role === "tool") && (SUBAGENT_TOOLS.has(msg.toolName) || subCallIds.has(msg.toolCallId ?? msg.tool_use_id))) continue;
    }

    if (role === "user" || role === "assistant") {
      if (typeof msg.content === "string") {
        text = msg.content;
      } else if (Array.isArray(msg.content)) {
        text = msg.content
          .filter((b: any) => b.type === "text")
          .map((b: any) => b.text)
          .join("\n");
      }
      // Assistant messages may have tool_use blocks
      if (role === "assistant" && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === "tool_use") {
            text += `\n[Tool call: ${block.name}(${JSON.stringify(block.input).slice(0, 500)})]`;
          } else if (withTools && block.type === "toolCall") {
            // pi-ai / pi-durable shape: { type: "toolCall", name, arguments }
            text += `\n[Tool call: ${block.name}(${JSON.stringify(block.arguments ?? {}).slice(0, 500)})]`;
          }
        }
      }
    } else if (role === "tool" || (withTools && role === "toolResult")) {
      // Tool result message
      const content =
        typeof msg.content === "string"
          ? msg.content.slice(0, 2000)
          : Array.isArray(msg.content)
            ? msg.content
                .filter((b: any) => b.type === "text")
                .map((b: any) => b.text)
                .join("\n")
                .slice(0, 2000)
            : JSON.stringify(msg.content).slice(0, 2000);
      text = `[Tool result: ${content}]`;
    }

    if (text.length > 0) {
      chunks.push({ id: entry.id, text: `[${role}] ${text}`, tokens: Math.ceil(text.length / 4) });
    }
  }

  return chunks;
}

/**
 * Group serialized entries into chunks of at most `tokenLimit` tokens (an oversized entry gets a chunk of its own).
 * A chunk's `id` is its LAST entry's id (the watermark a caller records once the chunk is observed). Pi's own
 * chunker in packages/memory-extension/index.ts instead ids a mid-stream chunk by its first entry; it keeps that.
 */
export function chunkSerialized(
  serialized: Array<{ id: string; text: string; tokens: number }>,
  tokenLimit = 5000,
): Array<{ id: string; text: string; tokenCount: number }> {
  const chunks: Array<{ id: string; text: string; tokenCount: number }> = [];
  let text = "";
  let tokens = 0;
  let lastId = "";
  for (const entry of serialized) {
    if (tokens + entry.tokens > tokenLimit && text.length > 0) {
      chunks.push({ id: lastId, text, tokenCount: tokens });
      text = "";
      tokens = 0;
    }
    text += (text ? "\n\n" : "") + entry.text;
    tokens += entry.tokens;
    lastId = entry.id;
  }
  if (text.length > 0) chunks.push({ id: lastId, text, tokenCount: tokens });
  return chunks;
}
