/**
 * Speech to text for the wolf's own machine (Telegram voice notes and audio).
 *
 * Two implementations behind one interface:
 * - local: ffmpeg decodes the audio to 16 kHz mono wav, whisper.cpp transcribes it.
 *   Env: WHISPER_MODEL (ggml model path, required), WHISPER_BIN (default `whisper-cli`
 *   on PATH), FFMPEG_BIN (default `ffmpeg` on PATH), WHISPER_LANGUAGE (default `auto`),
 *   WHISPER_THREADS (default 4).
 * - remote: POST the raw audio to `<TRANSCRIBE_ENDPOINT>/transcribe` (optional
 *   TRANSCRIBE_TOKEN as x-api-key) and read `{ text }`.
 * `selectTranscriber` prefers remote when an endpoint is set, else local when the
 * binaries and model exist, else reports what is missing.
 */
import { execFile as nodeExecFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

export interface TranscribeOptions { mime?: string; language?: string }
export interface Transcriber { kind: "remote" | "local"; transcribe(audio: Buffer | string, opts?: TranscribeOptions): Promise<{ text: string }> }
export type TranscriberSelection = Transcriber | { kind: "none"; reason: string };
export type ExecFile = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
export interface TranscribeDeps { env?: Record<string, string | undefined>; exists?: (path: string) => boolean; execFile?: ExecFile; fetch?: typeof fetch; tmpDir?: string }

const execFileAsync = promisify(nodeExecFile);
const defaultExecFile: ExecFile = async (file, args) => {
  const { stdout, stderr } = await execFileAsync(file, args, { maxBuffer: 16 * 1024 * 1024, timeout: 10 * 60_000 });
  return { stdout: String(stdout), stderr: String(stderr) };
};

/** A command name searched on PATH, or a path checked as is. */
function resolveBin(cmd: string, env: Record<string, string | undefined>, exists: (p: string) => boolean): string | undefined {
  if (cmd.includes("/")) return exists(cmd) ? cmd : undefined;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir && exists(join(dir, cmd))) return join(dir, cmd);
  }
  return undefined;
}

export function selectTranscriber(deps: TranscribeDeps = {}): TranscriberSelection {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const endpoint = env.TRANSCRIBE_ENDPOINT?.trim();
  if (endpoint) return httpTranscriber({ endpoint, token: env.TRANSCRIBE_TOKEN }, deps);

  const whisperName = env.WHISPER_BIN || "whisper-cli";
  const ffmpegName = env.FFMPEG_BIN || "ffmpeg";
  const whisperBin = resolveBin(whisperName, env, exists);
  const ffmpegBin = resolveBin(ffmpegName, env, exists);
  const model = env.WHISPER_MODEL;
  const missing: string[] = [];
  if (!whisperBin) missing.push(`whisper.cpp binary (${whisperName})`);
  if (!ffmpegBin) missing.push(`ffmpeg (${ffmpegName})`);
  if (!model) missing.push("WHISPER_MODEL (path to a ggml model)");
  else if (!exists(model)) missing.push(`whisper model at ${model}`);
  if (!whisperBin || !ffmpegBin || !model || missing.length) return { kind: "none", reason: `missing ${missing.join(", ")}` };

  const threads = Number(env.WHISPER_THREADS);
  return localWhisperTranscriber({ whisperBin, ffmpegBin, model, threads: threads > 0 ? threads : undefined, language: env.WHISPER_LANGUAGE }, deps);
}

export function localWhisperTranscriber(
  cfg: { whisperBin: string; model: string; ffmpegBin: string; threads?: number; language?: string },
  deps: TranscribeDeps = {},
): Transcriber {
  const execFile = deps.execFile ?? defaultExecFile;
  return {
    kind: "local",
    async transcribe(audio, opts = {}) {
      const scratch = await mkdtemp(join(deps.tmpDir ?? tmpdir(), "wolf-transcribe-"));
      try {
        const input = typeof audio === "string" ? audio : join(scratch, "input");
        if (typeof audio !== "string") await writeFile(input, audio);
        const wav = join(scratch, "audio.wav");
        await execFile(cfg.ffmpegBin, ["-hide_banner", "-loglevel", "error", "-i", input, "-ar", "16000", "-ac", "1", "-f", "wav", "-y", wav]);
        const language = opts.language ?? cfg.language ?? "auto";
        const { stdout } = await execFile(cfg.whisperBin, ["-m", cfg.model, "-f", wav, "-t", String(cfg.threads ?? 4), "-l", language, "-nt", "-np"]);
        const text = stdout.split("\n").map((l) => l.trim()).filter(Boolean).join(" ");
        return { text };
      } finally {
        await rm(scratch, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

export function httpTranscriber(cfg: { endpoint: string; token?: string }, deps: TranscribeDeps = {}): Transcriber {
  const fetchFn = deps.fetch ?? fetch;
  const url = cfg.endpoint.replace(/\/+$/, "") + "/transcribe";
  return {
    kind: "remote",
    async transcribe(audio, opts = {}) {
      const body = typeof audio === "string" ? await readFile(audio) : audio;
      const resp = await fetchFn(url, {
        method: "POST",
        headers: { "content-type": opts.mime ?? "application/octet-stream", ...(cfg.token ? { "x-api-key": cfg.token } : {}) },
        body: new Uint8Array(body),
      });
      if (!resp.ok) throw new Error(`transcribe endpoint answered ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      const json = (await resp.json()) as { text?: unknown };
      return { text: typeof json.text === "string" ? json.text : "" };
    },
  };
}
