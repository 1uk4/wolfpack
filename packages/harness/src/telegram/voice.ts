import type { TranscriberSelection } from "../transcribe/index.js";

export type VoiceResult = { ok: true; text: string } | { ok: false; reply: string };

const NOT_CONFIGURED =
  "🎙 Voice transcription is not configured on this wolf's machine. " +
  "Install whisper.cpp and ffmpeg and set WHISPER_MODEL to a ggml model, " +
  "or set TRANSCRIBE_ENDPOINT to a transcription server.";

/**
 * Turn a Telegram voice note or audio file into text on this machine.
 * `download` fetches the audio bytes; it is not called when nothing can transcribe.
 * `describe` renders an error as one line (the caller masks its bot token there).
 */
export async function voiceToText(
  transcriber: TranscriberSelection,
  download: () => Promise<Buffer>,
  mime: string,
  describe: (err: unknown) => string = (err) => (err instanceof Error ? err.message : String(err)),
): Promise<VoiceResult> {
  if (transcriber.kind === "none") {
    console.warn(`[telegram] voice transcription not configured: ${transcriber.reason}`);
    return { ok: false, reply: NOT_CONFIGURED };
  }
  try {
    const { text } = await transcriber.transcribe(await download(), { mime });
    return { ok: true, text };
  } catch (err) {
    const why = describe(err);
    console.error(`[telegram] transcribe failed (${transcriber.kind}): ${why}`);
    return { ok: false, reply: `🎙 couldn't transcribe: ${why.slice(0, 200)}` };
  }
}
