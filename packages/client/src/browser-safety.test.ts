// wolfpack-test: no-cache
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createV1Client } from "./index.js";
import { createMockV1Client } from "./mock/mock.js";

// Browser safety (work-wolfpack-Rwl02Eb): the SDK must run where there is no Node.
// Two proofs. (1) The calls run with Node's globals removed (not stubbed to undefined), so any use in a call path throws a
// ReferenceError. (2) A scan of every source file reachable from the SDK entry, including the @wolfpack/protocol root it
// imports, catches module-top-level use and `node:` imports, which the runtime proof cannot (vitest's loader needs `process`
// to import a module, so modules are loaded before the globals go).
const NODE_GLOBALS = ["process", "Buffer", "require", "global", "__dirname", "__filename", "setImmediate", "clearImmediate"] as const;

/** Runs `fn` with the Node globals removed and always puts them back, so a failure inside still reaches vitest's own (Node-based) reporter. */
async function withoutNodeGlobals<T>(fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, PropertyDescriptor>();
  for (const k of NODE_GLOBALS) {
    const d = Object.getOwnPropertyDescriptor(globalThis, k);
    if (d) saved.set(k, d);
    Reflect.deleteProperty(globalThis, k);
  }
  try {
    return await fn();
  } finally {
    for (const [k, d] of saved) Object.defineProperty(globalThis, k, d);
  }
}

/**
 * A plain in-memory Response. Node's own `Response` (undici) needs `Buffer` internally, which says nothing about the SDK, so the
 * fake fetch hands back the few members the SDK reads instead.
 */
function reply(type: string, body: { json?: unknown; bytes?: Uint8Array; frames?: string[] }): Response {
  const headers = new Map([["content-type", type]]);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
    json: async () => body.json,
    arrayBuffer: async () => body.bytes!.buffer.slice(0),
    blob: async () => new Blob([body.bytes!], { type }),
    body:
      body.frames &&
      new ReadableStream({
        start(c) {
          for (const f of body.frames!) c.enqueue(new TextEncoder().encode(f));
          c.close();
        },
      }),
  } as unknown as Response;
}

const here = dirname(fileURLToPath(import.meta.url));
const PROTOCOL_ROOT = resolve(here, "../../protocol/src/index.ts");

/** Non-test source files reachable from `entry` by relative imports and re-exports; `@wolfpack/protocol` (root only) and `@wolfpack/work` are followed to their source. */
function reachable(entry: string): string[] {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const spec = m[1]!;
      let target: string | undefined;
      if (spec === "@wolfpack/protocol") target = PROTOCOL_ROOT;
      else if (spec === "@wolfpack/work") target = resolve(here, "../../work/src/index.ts");
      else if (spec.startsWith(".")) target = resolve(dirname(file), spec.replace(/\.js$/, ".ts"));
      if (target && !target.endsWith("behaviours.ts") && existsSync(target)) walk(target);
    }
  };
  walk(entry);
  return [...seen];
}

describe("browser safety", () => {
  it("runs JSON, stream and byte requests and the mock with Node's globals removed", async () => {
    const replies: Response[] = [
      reply("application/json", {
        json: {
          items: [{ id: "w", name: "w", host: "h", status: "online", state: "online" }],
          next: null,
          wolves: [{ id: "w", name: "w", host: "h", status: "online" }],
        },
      }),
      reply("text/event-stream", {
        frames: [
          'data: {"type":"turn-end","id":1,"threadId":"w/home","at":"2026-01-01T00:00:00Z","actor":{"id":"w","kind":"wolf"},"turnId":"t","reason":"complete"}\n\n',
          "data: [DONE]\n\n",
        ],
      }),
      reply("image/png", { bytes: new Uint8Array([1, 2, 3]) }),
    ];
    const result = await withoutNodeGlobals(async () => {
      const present = NODE_GLOBALS.filter((k) => k in globalThis);
      const c = createV1Client({ baseUrl: "http://wolf.test", fetch: async () => replies.shift()! });
      const wolves = (await c.wolves.list()).items.map((w) => w.name);
      const seen: string[] = [];
      for await (const ev of c.threads.stream({ path: { id: "w/home" } })) seen.push(ev.type);
      const blob = await c.attachments.bytes({ path: { id: "w/home", attachmentId: "a1" } } as never);
      const att = { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type };
      const mocked = (await createMockV1Client().wolves.list()).items.length;
      return { present, wolves, seen, att, mocked };
    });
    expect(result.present).toEqual([]);
    expect(result.wolves).toEqual(["w"]);
    expect(result.seen).toEqual(["turn-end"]);
    expect(result.att).toEqual({ bytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" });
    expect(result.mocked).toBeGreaterThan(0);
  });

  it("no source file the SDK entry reaches (SDK and protocol root) imports node: or names a Node global", () => {
    const files = reachable(resolve(here, "index.ts"));
    expect(files.length).toBeGreaterThan(20); // the walk really reached the protocol
    const offenders: string[] = [];
    for (const f of files) {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      if (
        /["']node:|from\s+["'](fs|path|os|crypto|http|https|net|child_process|url|util|stream|buffer)["']|\bprocess\.(env|cwd|platform|argv|uptime|version)|\bBuffer\b|\brequire\(|\b__dirname\b|\b__filename\b|\bglobal\./.test(
          code,
        )
      )
        offenders.push(f.slice(here.length - 3));
    }
    expect(offenders).toEqual([]);
  });
});
