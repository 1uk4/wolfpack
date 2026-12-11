import type { SystemMap } from "../system-map.js";

/** Voice notes arrive through the Telegram bridge, which posts them to a /transcribe endpoint. Nothing serves that endpoint since the old agent server
 * was deleted (F18), so the transcribe step is unserved and the bridge replies that it could not transcribe (follow-up work-wolfpack-XosGiU4). No model prompt. */
export const VOICE_MAP: SystemMap = {
  id: "voice",
  title: "Voice",
  summary: "A Telegram voice note is downloaded and sent for transcription; the transcript would become the message. Unserved today: no transcription server answers, so the bridge replies that it could not transcribe. No model prompt is used.",
  triggers: [{ id: "t-voice", kind: "event", label: "A voice message arrives", description: "Telegram", codeRef: "packages/harness/src/telegram/index.ts:653" }],
  actors: [{ id: "owner", kind: "owner", label: "Owner" }, { id: "wolf", kind: "wolf", label: "Wolf thread" }],
  modelCalls: [],
  codeSteps: [
    { id: "transcribe", label: "Download the voice note and send it for transcription (unserved: no transcription server)", codeRef: "packages/harness/src/telegram/index.ts:615" },
  ],
  stores: [{ id: "thread", kind: "thread", label: "Thread" }],
  edges: [
    { from: "t-voice", to: "owner", label: "triggers", crosses: "voice note" },
    { from: "owner", to: "transcribe", label: "sends", crosses: "voice note audio" },
    { from: "transcribe", to: "wolf", label: "returns", crosses: "transcript text" },
    { from: "wolf", to: "thread", label: "writes", crosses: "message" },
  ],
  verifiedAgainst: "05ed98d4a",
};
