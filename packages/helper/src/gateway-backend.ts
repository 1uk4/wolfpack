import { connectService, GatewayError, type ListedTool, type ServiceConnection } from "@wolfpack/gateway";
import { HELPER_RESULT_MAX_CHARS } from "@wolfpack/protocol/helper-socket";
import { CallFailed, type Connection, ListTooLarge, ResultTooLarge, type ServiceBackend } from "./backend.js";
import { keyPrefix } from "./key-header.js";

// Lower than wolfd's: the helper is one process of 200 MB for every user.
const MAX_LIST_BYTES = 1024 * 1024;
const MAX_VALUES = 100_000;
const YIELD_EVERY_TOOLS = 20;
const MAX_RESPONSE_BYTES = 1024 * 1024;
// Left free for the note the gateway adds where it cuts a result.
const CUT_NOTE_CHARS = 200;
const CLOSE_MS = 3000;

export function gatewayBackend(connect: typeof connectService = connectService, closeMs = CLOSE_MS): ServiceBackend {
  const open = ({ address, header, key, privateOrigin }: Connection, signal: AbortSignal) =>
    connect({
      url: address,
      approvedPrivateOrigin: privateOrigin,
      key,
      keyHeader: { name: header, prefix: keyPrefix(header) },
      maxResponseBytes: MAX_RESPONSE_BYTES,
      maxListBytes: MAX_LIST_BYTES,
      maxListValues: MAX_VALUES,
      maxResponseValues: MAX_VALUES,
      yieldEveryTools: YIELD_EVERY_TOOLS,
      maxResultChars: HELPER_RESULT_MAX_CHARS - CUT_NOTE_CHARS,
      signal,
      retired: signal,
    });
  const close = (session: ServiceConnection) => session.close({ signal: AbortSignal.timeout(closeMs) }).catch(() => {});
  const listOf = async (session: ServiceConnection, signal: AbortSignal) => {
    try {
      return await session.listTools({ signal });
    } catch (error) {
      if (error instanceof GatewayError && error.kind === "too_large") throw new ListTooLarge();
      throw error;
    }
  };

  return {
    async list(connection, signal) {
      const session = await open(connection, signal);
      try {
        const { tools, dropped } = await listOf(session, signal);
        return { tools, omitted: dropped.length, done: () => close(session) };
      } catch (error) {
        await close(session);
        throw error;
      }
    },

    async tool(connection, name, signal) {
      const session = await open(connection, signal);
      let found: ListedTool | undefined;
      try {
        found = (await listOf(session, signal)).tools.find((t) => t.name === name);
      } catch (error) {
        await close(session);
        throw error;
      }
      if (!found) return { done: () => close(session) };
      const { hash } = found;
      return {
        definition: hash,
        done: () => close(session),
        async run(args = {}, running) {
          if (typeof args !== "object" || args === null || Array.isArray(args)) throw new CallFailed(false);
          const check = { rule: { allow: true, definitionHash: hash }, blocked: [], currentHash: hash };
          const outcome = await session.callTool(name, args as Record<string, unknown>, check, { signal: running });
          if (outcome.status === "unknown" && outcome.error.kind === "too_large") throw new ResultTooLarge();
          if (outcome.status !== "done") throw new CallFailed(outcome.status === "unknown");
          const { text, isError, truncated } = outcome;
          return { text, isError, truncated };
        },
      };
    },
  };
}
