/** Tool registry: wolf.yaml `tools:` names -> engine extensions + the tool names they provide. */
import {
  createBashTool,
  createEditTool,
  type BashExecution,
  createReadTool,
  DEFAULT_IMAGE_LIMITS,
  createWriteTool,
  type ImageLimits,
  type ImageProcessor,
  type PreparedImage,
} from "@earendil-works/pi-durable/tools";
import { createPhotonImages } from "@earendil-works/pi-durable/images";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { defineExtension, type Extension } from "@earendil-works/pi-durable";
import { readFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBroadSearch, checkWorkerCommand } from "../guards/command-guard.js";
import { trackBashTool, trackWriteTool } from "./change-hook.js";
import { checkWorkspaceTests } from "./test-rules.js";
import { reapAfterBash, tagEnv } from "./proc-tag.js";
import { bashViolation, fenceReadTool, fenceWriteTool, isSubagentConversation, threadIdOfConversation } from "./fence.js";
import { READONLY_TOOL_NAMES, ReadOnlyTools } from "./readonly-tools.js";

interface RegistryEntry {
  extension: Extension<never>;
  /** Tool names the extension registers (what `configure({tools})` selects). */
  tools: readonly string[];
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

type Size = { width: number; height: number } | undefined;

const larger = (a: Size, b: Size) => (b && (!a || b.width * b.height > a.width * a.height) ? b : a);

/** A GIF's first frame, the one decoded, may be larger than its screen. Undefined on a block this cannot follow. */
function gifSize(b: Uint8Array, v: DataView, screen: Size): Size {
  let i = 13 + (b[10] & 0x80 ? 3 << ((b[10] & 7) + 1) : 0);
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x2c) return larger(screen, { width: v.getUint16(i + 5, true), height: v.getUint16(i + 7, true) });
    if (b[i] === 0x21) {
      for (i += 2; i < b.length && b[i] !== 0;) i += b[i] + 1;
    } else if (b[i] !== 0) return undefined;
    i++;
  }
  return screen;
}

/** The largest size any chunk of an extended WebP declares: the picture or a frame may exceed the canvas. */
function webpSize(b: Uint8Array, v: DataView, from: number, to: number, found: Size): Size {
  const u24 = (at: number) => v.getUint16(at, true) | (v.getUint8(at + 2) << 16);
  for (let i = from; i + 8 <= Math.min(to, b.length);) {
    const id = ascii(b, i, 4);
    const length = v.getUint32(i + 4, true);
    const at = i + 8;
    if (id === "VP8 " && at + 10 <= b.length) {
      found = larger(found, { width: v.getUint16(at + 6, true) & 0x3fff, height: v.getUint16(at + 8, true) & 0x3fff });
    } else if (id === "VP8L" && at + 5 <= b.length) {
      const bits = v.getUint32(at + 1, true);
      found = larger(found, { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) });
    } else if (id === "ANMF" && at + 16 <= b.length) {
      found = larger(found, { width: 1 + u24(at + 6), height: 1 + u24(at + 9) });
      found = webpSize(b, v, at + 16, at + length, found);
    }
    i = at + length + (length & 1);
  }
  return found;
}

/**
 * Pixel size from an image header (PNG, GIF, JPEG, WebP, BMP); for GIF and WebP the largest one declared. Undefined when the signature is wrong or the header is
 * truncated or unreadable: the caller must treat that as "not a usable image", never guess.
 */
export function headerSize(b: Uint8Array, mime: string): Size {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const size = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined);
  try {
    if (mime === "image/png") {
      if (b.length < 24 || b[0] !== 0x89 || ascii(b, 1, 3) !== "PNG" || ascii(b, 12, 4) !== "IHDR") return undefined;
      return size(v.getUint32(16), v.getUint32(20));
    }
    if (mime === "image/gif") {
      if (b.length < 10 || !/^GIF8[79]a$/.test(ascii(b, 0, 6))) return undefined;
      const screen = size(v.getUint16(6, true), v.getUint16(8, true));
      return screen && gifSize(b, v, screen);
    }
    if (mime === "image/jpeg") {
      if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) return undefined;
        const m = b[i + 1];
        if (m === 0xff) {
          i++; // fill byte
          continue;
        }
        // Markers with no length, or a scan before the size: decoders walk these differently, so no size is trusted.
        if (m <= 0x01 || (m >= 0xd0 && m <= 0xda)) return undefined;
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return size(v.getUint16(i + 7), v.getUint16(i + 5));
        i += 2 + v.getUint16(i + 2);
      }
      return undefined;
    }
    if (mime === "image/bmp") {
      if (b.length < 26 || ascii(b, 0, 2) !== "BM") return undefined;
      const info = v.getUint32(14, true);
      if (info === 12) return size(v.getUint16(18, true), v.getUint16(20, true));
      // a negative height means the rows are stored top-down
      return info >= 40 ? size(v.getInt32(18, true), Math.abs(v.getInt32(22, true))) : undefined;
    }
    if (mime === "image/webp") {
      if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return undefined;
      const kind = ascii(b, 12, 4);
      if (kind === "VP8X") {
        const canvas = size(1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
        return webpSize(b, v, 30, b.length, canvas);
      }
      if (kind === "VP8 ") return size(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
      if (kind === "VP8L") {
        const bits = v.getUint32(21, true);
        return size(1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff));
      }
    }
  } catch {
    /* truncated header */
  }
  return undefined;
}

/**
 * What `read` does without a processor: an image already within the limits passes through; anything else is
 * refused, saying whether it is too large or simply unreadable. Used when Photon cannot run here, so that never
 * turns into an opaque error.
 */
function passthrough(bytes: Uint8Array, mimeType: string, limits: ImageLimits, why: string): PreparedImage {
  // BMP has to be converted, so without a processor it is never sent as it is
  const size = mimeType === "image/bmp" ? undefined : headerSize(bytes, mimeType);
  const unavailable = `the image processor is unavailable (${why})`;
  if (size === undefined) throw new Error(`unsupported or unreadable image, and ${unavailable}`);
  const mib = (limits.maxBytes / 1048576).toFixed(1);
  if (size.width > limits.maxWidth || size.height > limits.maxHeight || Math.ceil(bytes.length / 3) * 4 > limits.maxBytes) {
    throw new Error(
      `image too large to process here: it exceeds ${limits.maxWidth}x${limits.maxHeight} or ${mib} MiB and ${unavailable}; send a smaller image`,
    );
  }
  return { data: Buffer.from(bytes).toString("base64"), mimeType };
}

/** Failures no retry will fix: the environment cannot run Photon at all (e.g. no `import.meta.url` in a CJS bundle). */
const structural = (e: unknown) => {
  // A failed file read (its message names the .wasm) may pass: retry it.
  if ((e as NodeJS.ErrnoException).syscall) return false;
  const m = e instanceof Error ? e.message : String(e);
  return /import\.meta|reading 'endsWith'|\bfilename\b.*(undefined|must be)|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION|wasm/i.test(
    m,
  );
};

/** The most pixels Photon takes on the calling thread: it blocks the whole wolf (8000x8000 measured at 3.5 s). */
const MAX_IN_PROCESS_PIXELS = 50_000_000;

/** A refusal of this image: it says nothing about whether the processor works. */
class ImageRefused extends Error {}

/**
 * Release bundles carry `photon_rs_bg.wasm` beside the bundled file (scripts/install/copy-image-wasm.mjs): no package is there to resolve it
 * from, nor the worker script, so Photon runs on the calling thread, capped by the header's pixel count (an unreadable header is refused).
 * From source or an installed package there is no such file. `base` is this module's URL.
 */
export async function loadPhoton(base: string = import.meta.url): Promise<ImageProcessor> {
  // A CJS bundle has no `import.meta.url`: that is left to the package loader, which reports it.
  if (!base?.startsWith("file:")) return createNodePhotonImages();
  let wasm: Uint8Array;
  try {
    wasm = await readFile(new URL("./photon_rs_bg.wasm", base));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return createNodePhotonImages();
  }
  const photon = createPhotonImages(wasm);
  return {
    async prepare(bytes, mimeType, limits) {
      const size = headerSize(bytes, mimeType);
      if (!size) throw new ImageRefused("can't read the image's size; save it as PNG or JPEG and try again");
      const pixels = size.width * size.height;
      if (pixels > MAX_IN_PROCESS_PIXELS) {
        throw new ImageRefused(
          `image is ${size.width}x${size.height} (${pixels} pixels), over the limit of ${MAX_IN_PROCESS_PIXELS} pixels; send a smaller image`,
        );
      }
      return photon.prepare(bytes, mimeType, limits);
    },
  };
}

/**
 * Without a processor `read` rejects any image over 2000px a side or 4.5 MiB, which covers an ordinary retina
 * screenshot, so the model gets an error instead of the picture. Photon (WASM, in a worker thread) shrinks and
 * re-encodes to fit. Loaded on the first image so wolves that never read one do not pay for it. When it cannot be
 * used, `read` degrades to the no-processor behaviour with a clear message. A structural cause (Photon cannot
 * resolve its WASM or worker from a CJS bundle, which is the deployed harness today) is warned about once and
 * remembered for the process; a transient one is retried on the next image.
 */
export function lazyImageProcessor(load: () => Promise<ImageProcessor> = loadPhoton): ImageProcessor {
  let loaded: Promise<ImageProcessor> | undefined;
  let worked = false;
  let unavailable: string | undefined;
  return {
    async prepare(bytes, mimeType, limits) {
      if (unavailable !== undefined) return passthrough(bytes, mimeType, limits, unavailable);
      try {
        const out = await (await (loaded ??= load())).prepare(bytes, mimeType, limits);
        worked = true;
        return out;
      } catch (e) {
        // A refusal, or any failure once it has handled an image, is about that image: surface it.
        if (worked || e instanceof ImageRefused) throw e;
        loaded = undefined;
        const why = e instanceof Error ? e.message : String(e);
        if (structural(e)) {
          unavailable = why;
          console.warn(`[wolfd] image processor unavailable for this process: ${why}`);
        } else {
          console.warn(`[wolfd] image processor failed, will retry on the next image: ${why}`);
        }
        return passthrough(bytes, mimeType, limits, why);
      }
    },
  };
}

/**
 * Runs before every command of the coding bash tool: the off-limits fence, and the agent-run marker. The marker goes
 * into this execution's env only, never wolfd's process.env: whatever else wolfd starts (a terminal, a dev stack) is not an agent shell.
 */
export function prepareCodingBash(execution: BashExecution, api?: { conversationId: unknown }): void {
  const refused = bashViolation(execution.cwd, execution.command);
  if (refused) throw new Error(refused);
  execution.env.WOLFPACK_AGENT_RUN = "1";
  const threadId = threadIdOfConversation(api?.conversationId);
  tagEnv(execution.env, threadId, isSubagentConversation(api?.conversationId) ? String(api?.conversationId) : "main"); // before withoutGitHubCredentials rebuilds the env from it
  if (threadId) execution.env.WOLFPACK_THREAD_ID = threadId; // the CLI defaults --workspace from the spawning thread
  if (isSubagentConversation(api?.conversationId)) {
    const blocked = checkWorkerCommand(execution.command, execution.cwd);
    if (blocked) throw new Error(blocked);
    withoutGitHubCredentials(execution);
  }
  const broad = checkBroadSearch(execution.command);
  if (broad) throw new Error(broad);
  // the workspace's own tests rule (workspace.yaml `tests:`): every agent shell, subagent or not, runs tests the way the workspace says
  const testRefused = checkWorkspaceTests(execution.command, execution.cwd);
  if (testRefused) throw new Error(testRefused);
}

/**
 * A subagent's shell is a copy of wolfd's environment with the ways to authenticate to GitHub taken out: every GH_* and
 * GITHUB_* variable, SSH_AUTH_SOCK, `gh` pointed at an empty config dir under the wolf's den (no stored login), ssh made
 * to fail (GIT_SSH_COMMAND) and no credential prompts. It is a second layer behind the command guard, not a guarantee:
 * credentials stored elsewhere (a git credential helper, ~/.ssh keys used by a program the guard does not see) are not removed.
 * Workers never push (wolfd merges in its own process), so nothing legitimate needs any of it. The main wolf's shell is not touched.
 */
export function withoutGitHubCredentials(execution: BashExecution, base: NodeJS.ProcessEnv = process.env): void {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...base, ...execution.env })) if (v !== undefined && !/^(GH_|GITHUB_)/.test(k) && k !== "SSH_AUTH_SOCK") env[k] = v;
  const empty = join(base.WOLF_DEN || tmpdir(), "no-gh-config");
  mkdirSync(empty, { recursive: true, mode: 0o700 });
  env.GH_CONFIG_DIR = empty;
  env.GIT_SSH_COMMAND = "false";
  env.GIT_TERMINAL_PROMPT = "0";
  execution.env = env;
  execution.inheritEnv = false;
}

/** Seconds a bash call may run when the caller passes no timeout (work-wolfpack-mtoN31X: one home-wide find ran 52 minutes). */
export const DEFAULT_BASH_TIMEOUT_S = 600;
/** Applies DEFAULT_BASH_TIMEOUT_S to a call without a timeout and words a timeout so the model scopes the next attempt. An explicit timeout wins. */
export function withDefaultBashTimeout<T extends { execute: (...a: any[]) => any }>(tool: T, defaultSeconds = DEFAULT_BASH_TIMEOUT_S): T {
  const inner = tool.execute;
  return {
    ...tool,
    description: `${(tool as { description?: string }).description ?? ""} Default timeout ${defaultSeconds} s; pass \`timeout\` (seconds) for longer commands such as builds, installs, deploys or full test runs.`,
    execute: async (args: { timeout?: number }, ...rest: unknown[]) => {
      const seconds = args?.timeout ?? defaultSeconds;
      try {
        return await inner({ ...args, timeout: seconds }, ...rest);
      } catch (e) {
        if (e instanceof Error && /timed out after/i.test(e.message))
          throw new Error(`Command timed out after ${seconds}s; scope the search (no find / or home-wide grep), or pass timeout`);
        throw e;
      }
    },
  } as T;
}

/** `wolfd --check-image`: what `read` does with an image file, so a release check can prove the built bundle can resize. Returns the sizes. */
export async function checkImage(path: string): Promise<string> {
  const out = await lazyImageProcessor().prepare(new Uint8Array(await readFile(path)), "image/png", DEFAULT_IMAGE_LIMITS);
  if (!out?.resized) throw new Error("image was not resized");
  const { from, to } = out.resized;
  return `${from.width}x${from.height} -> ${to.width}x${to.height}`;
}

// (the same four tools as createCodingTools, with write and edit held to a worktree child's root: see fence.ts)
const CodingTools = defineExtension({
  name: "coding-tools",
  tools: [
    fenceReadTool(createReadTool({ images: lazyImageProcessor() })),
    trackWriteTool(fenceWriteTool(createWriteTool())),
    trackWriteTool(fenceWriteTool(createEditTool())),
    trackBashTool(reapAfterBash(withDefaultBashTimeout(createBashTool({ prepare: (execution, api) => prepareCodingBash(execution, api) })))),
  ],
});

const REGISTRY: Record<string, RegistryEntry> = {
  coding: { extension: CodingTools as unknown as Extension<never>, tools: ["read", "write", "edit", "bash"] },
  readonly: { extension: ReadOnlyTools as unknown as Extension<never>, tools: READONLY_TOOL_NAMES },
};

export const TOOL_REGISTRY_NAMES: readonly string[] = Object.keys(REGISTRY);

export interface ResolvedTools {
  /** Pass as `openWolfEngine({ extensions })`. */
  extensions: Extension[];
  /** Pass as `configure({ tools })`. */
  tools: string[];
}

/** Resolve registry names; throws on an unknown name. Grows by demand (ADR 003 buckets apply). */
export function resolveToolNames(names: readonly string[]): ResolvedTools {
  const extensions: Extension[] = [];
  const tools: string[] = [];
  for (const n of names) {
    const entry = REGISTRY[n];
    if (!entry) throw new Error(`unknown tool registry name "${n}" (known: ${TOOL_REGISTRY_NAMES.join(", ")})`);
    extensions.push(entry.extension as unknown as Extension);
    tools.push(...entry.tools);
  }
  return { extensions, tools };
}
