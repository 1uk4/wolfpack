import type { ConfigureOptions, EngineConversation } from "@wolfpack/engine/turn";

/** `root(init)` only applies at creation; on later starts configure when stored state differs from desired. */
export async function reconcile(conv: EngineConversation, want: ConfigureOptions, onInstructionsChanged?: () => Promise<void>): Promise<void> {
  const w = await conv.watch();
  const have = w.snapshot.agent;
  await w.stop();
  const haveTools = Array.isArray(have.tools) ? have.tools : undefined;
  const sameTools =
    haveTools !== undefined && want.tools !== undefined && haveTools.length === want.tools.length && want.tools.every((t, i) => haveTools[i] === t);
  const same =
    have.model?.provider === want.model?.provider &&
    have.model?.modelId === want.model?.modelId &&
    have.cwd === want.cwd &&
    have.instructions === want.instructions &&
    (have.thinkingLevel ?? undefined) === (want.thinkingLevel ?? undefined) &&
    sameTools;
  if (!same) await conv.configure(want);
  // A recorded (snapshotted) Claude system prompt would outlive the edit, and the engine has no way to reconfigure it in place: drop the provider session so the next round rebuilds it (only on a real change; conversation history lives in the engine and is kept).
  if (have.instructions !== want.instructions) await onInstructionsChanged?.();
}
