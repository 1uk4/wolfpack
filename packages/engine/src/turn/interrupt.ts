/**
 * Owner interrupts over a conversation, kept apart from pi-durable so the order is testable with a fake.
 * - Stop: kill the running tools (conv abort), write the cut note, answer the request, then one short no-tools final step ("stopped while X; state Y").
 * - Steer while busy: kill the running tools, write the cut note, then deliver the message as the next turn's input. The abort
 *   withdraws queued inputs, so the steer is submitted only after it, never before.
 * Nothing here is protected or waited: the abort signal SIGKILLs the process group at once.
 */
export const STOP_FINAL_TIMEOUT_MS = 15_000;
export const STOP_FINAL_INSTRUCTION =
  'The owner pressed Stop and the running tool was killed. Reply with exactly one line and nothing else: "stopped while <what you were doing>; state <what you know about the state, or unknown>". Do not call tools.';
export const STOP_FALLBACK_LINE = "stopped by owner; the cut command's state is unknown, check it first";

export interface StopOps {
  /** Kills the running tools, resolves when idle. */
  abort(): Promise<void>;
  /** Writes the cut note into the model's context. */
  note(): Promise<void>;
  /** One no-tools model step with the instruction; resolves when it ended. May reject. */
  finalStep(instruction: string, token: { cancelled: boolean }): Promise<void>;
  /** Called when the final step fails or times out, with the fallback line to record (it also ends the hung step). */
  fallback(line: string): Promise<void>;
  log?(msg: string): void;
}

/**
 * Resolves once the tools are killed and the note is written (the caller's Stop request is answered then); the short final
 * reply runs after that, and `final` settles when it (or its fallback) is done. Nobody waits on the model.
 */
export async function stopConversation(ops: StopOps, timeoutMs = STOP_FINAL_TIMEOUT_MS): Promise<{ final: Promise<void> }> {
  await ops.abort();
  await ops.note().catch((e) => ops.log?.(`stop: cut note failed: ${String(e)}`));
  const run = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const token = { cancelled: false }; // set once the race is lost: a late finalStep must not submit its reply
    try {
      await Promise.race([
        ops.finalStep(STOP_FINAL_INSTRUCTION, token),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error("final step timed out")), timeoutMs);
        }),
      ]);
    } catch (e) {
      token.cancelled = true;
      ops.log?.(`stop: final step failed: ${e instanceof Error ? e.message : String(e)}`);
      await ops.fallback(STOP_FALLBACK_LINE).catch((err) => ops.log?.(`stop: fallback line failed: ${String(err)}`));
    } finally {
      clearTimeout(timer);
    }
  };
  return { final: Promise.resolve().then(run) };
}

/** Steer: when the conversation is busy, cut it, note the cut, then deliver. */
export async function steerConversation<R>(ops: {
  tryStart(): Promise<R | "busy">;
  abort(): Promise<void>;
  note(): Promise<void>;
  deliver(): Promise<R>;
  log?(msg: string): void;
}): Promise<R> {
  const first = await ops.tryStart();
  if (first !== "busy") return first;
  await ops.abort();
  await ops.note().catch((e) => ops.log?.(`steer: cut note failed: ${String(e)}`));
  return ops.deliver();
}
