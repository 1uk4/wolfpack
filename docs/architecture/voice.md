# Voice transcription

The Telegram bridge (`extensions/wolfpack-telegram`) turns voice notes, audio files and video notes into text messages. Transcription runs in-process on the wolf's own machine (the in-process transcriber is since removed; no whisper code remains in the tree); there is no hub route and no separate server.

## How the transcriber is chosen

For each voice message the bridge picks, in order:

1. **Remote**, when `TRANSCRIBE_ENDPOINT` is set: the raw audio is POSTed to `<TRANSCRIBE_ENDPOINT>/transcribe` with its MIME type as `content-type` (and `TRANSCRIBE_TOKEN` as `x-api-key` when set). The server answers `{ "text": "..." }`. Any server with that contract works.
2. **Local whisper.cpp**, when the whisper.cpp binary, ffmpeg and a model are all found: ffmpeg decodes the audio to 16 kHz mono wav, then whisper.cpp transcribes it.
3. **Not configured**: the bridge replies to the Telegram user that voice transcription is not configured and how to enable it. The wolf keeps running.

A failed transcription (server error, ffmpeg or whisper exit) is replied to the user as "couldn't transcribe: <reason>". The choice is made per message, so installing whisper.cpp needs no restart; env changes need the wolf's environment to pick them up.

## Enable local transcription

1. Install ffmpeg and whisper.cpp (`brew install ffmpeg whisper-cpp` on macOS, or build whisper.cpp from source; the CLI is `whisper-cli`).
2. Download a ggml model, e.g. `ggml-base.en.bin` (small, English) or `ggml-large-v3-turbo.bin` (multilingual, slower), from the whisper.cpp models page.
3. Set in the wolf's environment:

| Variable | Default | Meaning |
|---|---|---|
| `WHISPER_MODEL` | none (required) | Path to the ggml model |
| `WHISPER_BIN` | `whisper-cli` on `PATH` | whisper.cpp CLI (name or path) |
| `FFMPEG_BIN` | `ffmpeg` on `PATH` | ffmpeg (name or path) |
| `WHISPER_LANGUAGE` | `auto` | ISO code to force a language |
| `WHISPER_THREADS` | `4` | whisper.cpp threads |

## Remote option

Set `TRANSCRIBE_ENDPOINT` (base URL, without `/transcribe`) and optionally `TRANSCRIBE_TOKEN`. The remote option wins over local when both are configured. The work hub token (`WORK_TOKEN`) is never sent to the transcription server, and the hub (`WORK_ENDPOINT`) is not used as a fallback: it has no transcription route.
