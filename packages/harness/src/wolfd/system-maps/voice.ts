import type { SystemMap } from "@wolfpack/protocol";

/** Voice notes arrive through the Telegram bridge; speech-to-text is local whisper.cpp (packages/agent/src/routes/transcribe.ts), no model prompt. */
export const VOICE_MAP: SystemMap = {
  id: "voice",
  title: "Voice",
  summary: "A Telegram voice note is downloaded and posted to the agent's /transcribe endpoint, decoded with ffmpeg and transcribed by local whisper.cpp; the transcript becomes the message. No model prompt is used.",
  triggers: [{ id: "t-voice", kind: "event", label: "A voice message arrives", description: "Telegram", codeRef: "packages/harness/src/telegram/index.ts:653" }],
  actors: [{ id: "owner", kind: "owner", label: "Owner" }, { id: "wolf", kind: "wolf", label: "Wolf thread" }],
  modelCalls: [],
  codeSteps: [
    { id: "transcribe", label: "Download audio and POST to /transcribe", codeRef: "packages/harness/src/telegram/index.ts:615" },
    { id: "ffmpeg", label: "Decode to mono 16 kHz WAV (ffmpeg)", codeRef: "packages/agent/src/routes/transcribe.ts:109" },
    { id: "whisper", label: "whisper.cpp speech-to-text (external binary, not a model-tier call)", codeRef: "packages/agent/src/routes/transcribe.ts:126" },
  ],
  stores: [{ id: "thread", kind: "thread", label: "Thread" }],
  edges: [
    { from: "t-voice", to: "owner", label: "triggers", crosses: "voice note" },
    { from: "owner", to: "transcribe", label: "sends", crosses: "voice note audio" },
    { from: "transcribe", to: "ffmpeg", label: "sends", crosses: "raw audio bytes" },
    { from: "ffmpeg", to: "whisper", label: "sends", crosses: "16 kHz WAV" },
    { from: "whisper", to: "transcribe", label: "returns", crosses: "text, language" },
    { from: "transcribe", to: "wolf", label: "returns", crosses: "transcript text" },
    { from: "wolf", to: "thread", label: "writes", crosses: "message" },
  ],
  verifiedAgainst: "05ed98d4a",
};
