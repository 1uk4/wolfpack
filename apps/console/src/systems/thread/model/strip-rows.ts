import type { SubagentState } from "@wolfpack/protocol";

/** The hint under the message field: what sending does right now. */
export const messageHint = (state: SubagentState | undefined): { mode: "steer" | "resume"; text: string } =>
  state === "running" || state === "queued"
    ? { mode: "steer", text: "The subagent is running: your message steers it." }
    : { mode: "resume", text: "The subagent is not running: your message resumes it." };

/**
 * Sends the owner's message: steering when `mode` is "steer", else starting a turn. Only a real 409 (the guess about the child's
 * state was stale) is retried, once, the other way; any other error is thrown as it is.
 */
export async function sendMessage(post: (whenBusy: "steer" | "reject") => Promise<unknown>, mode: "steer" | "resume"): Promise<void> {
  const first = mode === "steer" ? "steer" : "reject";
  try {
    await post(first);
  } catch (e) {
    const x = e as { status?: number; code?: string };
    if (x.status !== 409 && x.code !== "conflict") throw e;
    await post(first === "steer" ? "reject" : "steer");
  }
}
