import { describe, expect, it } from "vitest";
import type { Transcriber } from "../transcribe/index.js";
import { voiceToText } from "./voice.js";

const audio = async () => Buffer.from("ogg");

describe("telegram voice notes", () => {
  it("replies that voice transcription is not configured, with how to enable it, when no transcriber is available", async () => {
    const out = await voiceToText({ kind: "none", reason: "missing ffmpeg (ffmpeg)" }, audio, "audio/ogg");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.reply).toMatch(/not configured/);
    expect(!out.ok && out.reply).toMatch(/WHISPER_MODEL/);
    expect(!out.ok && out.reply).toMatch(/TRANSCRIBE_ENDPOINT/);
  });

  it("returns the transcript, or a could-not-transcribe reply when the transcriber fails", async () => {
    const ok: Transcriber = { kind: "local", transcribe: async () => ({ text: "hello" }) };
    expect(await voiceToText(ok, audio, "audio/ogg")).toEqual({ ok: true, text: "hello" });
    const broken: Transcriber = { kind: "remote", transcribe: async () => { throw new Error("endpoint answered 503"); } };
    const out = await voiceToText(broken, audio, "audio/ogg");
    expect(!out.ok && out.reply).toMatch(/couldn't transcribe.*503/);
  });
});
