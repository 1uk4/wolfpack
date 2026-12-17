import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { httpTranscriber, localWhisperTranscriber, selectTranscriber, type ExecFile } from "./index.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "transcribe-test-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("selectTranscriber", () => {
  const onDisk = (...paths: string[]) => (p: string) => paths.includes(p);

  it("picks the remote endpoint when one is set, the local whisper.cpp when binaries and model are found, else not configured", () => {
    const local = { PATH: "/usr/bin:/opt/bin", WHISPER_MODEL: "/models/ggml-base.bin" };
    const found = onDisk("/opt/bin/whisper-cli", "/usr/bin/ffmpeg", "/models/ggml-base.bin");

    expect(selectTranscriber({ env: { ...local, TRANSCRIBE_ENDPOINT: "https://stt.example" }, exists: found }).kind).toBe("remote");
    expect(selectTranscriber({ env: local, exists: found }).kind).toBe("local");

    const none = selectTranscriber({ env: local, exists: onDisk("/usr/bin/ffmpeg", "/models/ggml-base.bin") });
    expect(none.kind).toBe("none");
    expect(none.kind === "none" && none.reason).toMatch(/whisper-cli/);
    expect(selectTranscriber({ env: { PATH: "/usr/bin:/opt/bin" }, exists: found }).kind).toBe("none");
  });
});

describe("local whisper.cpp transcriber", () => {
  it("converts the audio to 16 kHz mono wav with ffmpeg, runs whisper on it and returns the text", async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const execFile: ExecFile = async (file, args) => {
      calls.push({ file, args });
      return { stdout: file === "/bin/whisper-cli" ? "\n Hello there.\n How are you?\n" : "", stderr: "" };
    };
    const input = join(dir, "note.ogg");
    await writeFile(input, "opus-bytes");
    const t = localWhisperTranscriber({ whisperBin: "/bin/whisper-cli", model: "/m/ggml.bin", ffmpegBin: "/bin/ffmpeg", threads: 2 }, { execFile, tmpDir: dir });

    const out = await t.transcribe(input, { mime: "audio/ogg", language: "en" });

    expect(out.text).toBe("Hello there. How are you?");
    expect(calls.map((c) => c.file)).toEqual(["/bin/ffmpeg", "/bin/whisper-cli"]);
    const wav = calls[0]!.args.at(-1)!;
    expect(wav).toMatch(/\.wav$/);
    expect(calls[0]!.args).toEqual(["-hide_banner", "-loglevel", "error", "-i", input, "-ar", "16000", "-ac", "1", "-f", "wav", "-y", wav]);
    expect(calls[1]!.args).toEqual(["-m", "/m/ggml.bin", "-f", wav, "-t", "2", "-l", "en", "-nt", "-np"]);
  });

  it("writes buffered audio to a scratch file for ffmpeg and removes it afterwards", async () => {
    let seen = "";
    let inputPath = "";
    const execFile: ExecFile = async (file, args) => {
      if (file === "ffmpeg") { inputPath = args[4]!; seen = await readFile(inputPath, "utf8"); }
      return { stdout: "hi", stderr: "" };
    };
    const t = localWhisperTranscriber({ whisperBin: "whisper-cli", model: "/m.bin", ffmpegBin: "ffmpeg" }, { execFile, tmpDir: dir });

    expect((await t.transcribe(Buffer.from("raw-audio"), { mime: "audio/ogg" })).text).toBe("hi");
    expect(seen).toBe("raw-audio");
    await expect(readFile(inputPath)).rejects.toThrow(/ENOENT/);
  });
});

describe("http transcriber", () => {
  it("posts the audio bytes to <endpoint>/transcribe with the token and reads the text", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ text: "remote words" }), { status: 200 });
    }) as unknown as typeof fetch;
    const t = httpTranscriber({ endpoint: "https://stt.example/", token: "tok" }, { fetch: fetchFn });

    expect((await t.transcribe(Buffer.from("abc"), { mime: "audio/ogg" })).text).toBe("remote words");
    expect(requests[0]!.url).toBe("https://stt.example/transcribe");
    expect(requests[0]!.init.method).toBe("POST");
    expect(requests[0]!.init.headers).toMatchObject({ "content-type": "audio/ogg", "x-api-key": "tok" });
    expect(Buffer.from(requests[0]!.init.body as Uint8Array).toString()).toBe("abc");
  });

  it("fails with the status when the endpoint answers an error", async () => {
    const fetchFn = (async () => new Response("model missing", { status: 503 })) as unknown as typeof fetch;
    const t = httpTranscriber({ endpoint: "https://stt.example" }, { fetch: fetchFn });
    await expect(t.transcribe(Buffer.from("abc"), {})).rejects.toThrow(/503/);
  });
});
