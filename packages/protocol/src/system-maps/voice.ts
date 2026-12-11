import type { SystemMap } from "../system-map.js";

/** Voice notes arrive through the Telegram bridge, which downloads them and transcribes them in-process on the wolf's own machine
 * (packages/harness/src/transcribe): a remote transcription server when one is configured, else local whisper.cpp, else the
 * bridge replies that voice transcription is not configured (work-wolfpack-XosGiU4). No model prompt. */
export const VOICE_MAP: SystemMap = {
  id: "voice",
  title: "Voice",
  summary: "A Telegram voice note is downloaded and transcribed on the wolf's own machine, by a remote transcription server if one is configured, else by local whisper.cpp. The transcript becomes the message. When neither is set up the bridge replies that voice transcription is not configured. No model prompt is used.",
  triggers: [{ id: "t-voice", kind: "event", label: "A voice message arrives", description: "Telegram", codeRef: "packages/harness/src/telegram/index.ts:632" }],
  actors: [{ id: "owner", kind: "owner", label: "Owner" }, { id: "wolf", kind: "wolf", label: "Wolf thread" }],
  modelCalls: [],
  codeSteps: [
    { id: "download", label: "Download the voice note from Telegram", codeRef: "packages/harness/src/telegram/index.ts:617" },
    { id: "transcribe", label: "Transcribe on this machine: remote server if configured, else local whisper.cpp, else reply not configured", codeRef: "packages/harness/src/transcribe/index.ts:42" },
  ],
  stores: [{ id: "thread", kind: "thread", label: "Thread" }],
  edges: [
    { from: "t-voice", to: "owner", label: "triggers", crosses: "voice note" },
    { from: "owner", to: "download", label: "sends", crosses: "voice note" },
    { from: "download", to: "transcribe", label: "sends", crosses: "voice note audio" },
    { from: "transcribe", to: "wolf", label: "returns", crosses: "transcript text" },
    { from: "wolf", to: "thread", label: "writes", crosses: "message" },
  ],
  verifiedAgainst: "af6b8ad43",
};
