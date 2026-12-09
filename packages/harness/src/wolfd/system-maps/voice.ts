import type { SystemMap } from "@wolfpack/protocol";

/** Voice notes arrive through the Telegram bridge; no model call or prompt is involved. */
export const VOICE_MAP: SystemMap = {
  id: "voice",
  title: "Voice",
  summary: "A Telegram voice note is downloaded and posted to the agent's /transcribe endpoint; the transcript becomes the message. No model prompt is used.",
  trigger: { kind: "event", description: "A voice message arrives in Telegram", codeRef: "packages/harness/src/telegram/index.ts:653" },
  actors: [{ id: "owner", kind: "owner", label: "Owner" }, { id: "wolf", kind: "wolf", label: "Wolf thread" }],
  modelCalls: [],
  codeSteps: [{ id: "transcribe", label: "Download audio and POST to /transcribe", codeRef: "packages/harness/src/telegram/index.ts:615" }],
  stores: [{ id: "thread", kind: "thread", label: "Thread" }],
  edges: [
    { from: "owner", to: "transcribe", label: "sends", crosses: "voice note audio" },
    { from: "transcribe", to: "wolf", label: "returns", crosses: "transcript text" },
    { from: "wolf", to: "thread", label: "writes", crosses: "message" },
  ],
  verifiedAgainst: "05ed98d4a",
};
