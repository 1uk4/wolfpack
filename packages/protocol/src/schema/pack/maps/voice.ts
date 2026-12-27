import type { SystemMap } from "../system-map.js";

/** Voice notes arrive through the Telegram bridge (packages/telegram-extension), which downloads them and hands them to the
 * wolf as an audio attachment. Nothing transcribes them under wolfd: the in-process transcriber (work-wolfpack-XosGiU4) lived
 * only in the standalone harness wolf, deleted in work-wolfpack-dxFaxTX. No model prompt. */
export const VOICE_MAP: SystemMap = {
  id: "voice",
  title: "Voice",
  summary:
    "A Telegram voice note is downloaded by the Telegram bridge and reaches the wolf as an audio file attachment. It is not transcribed: the transcriber lived only in the removed standalone wolf. No model prompt is used.",
  triggers: [{ id: "t-voice", kind: "event", label: "A voice message arrives", description: "Telegram", codeRef: "packages/telegram-extension/index.ts:649" }],
  actors: [
    { id: "owner", kind: "owner", label: "Owner" },
    { id: "wolf", kind: "wolf", label: "Wolf thread" },
  ],
  modelCalls: [],
  codeSteps: [
    { id: "download", label: "Download the voice note from Telegram and attach it as an audio file", codeRef: "packages/telegram-extension/index.ts:427" },
  ],
  stores: [{ id: "thread", kind: "thread", label: "Thread" }],
  edges: [
    { from: "t-voice", to: "owner", label: "triggers", crosses: "voice note" },
    { from: "owner", to: "download", label: "sends", crosses: "voice note" },
    { from: "download", to: "wolf", label: "sends", crosses: "audio attachment" },
    { from: "wolf", to: "thread", label: "writes", crosses: "message" },
  ],
  verifiedAgainst: "af6b8ad43",
};
