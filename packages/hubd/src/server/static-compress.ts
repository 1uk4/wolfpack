import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

export type Encoding = "br" | "gzip";

export function negotiate(header: string | undefined): Encoding | undefined {
  const q = new Map<string, number>();
  for (const part of (header ?? "").toLowerCase().split(",")) {
    const [name = "", ...params] = part.split(";").map((s) => s.trim());
    const weight = params.find((p) => p.startsWith("q="));
    q.set(name, weight === undefined ? 1 : Number(weight.slice(2)) || 0);
  }
  const br = q.get("br") ?? q.get("*") ?? 0;
  const gz = q.get("gzip") ?? q.get("*") ?? 0;
  if (br > 0 && br >= gz) return "br";
  return gz > 0 ? "gzip" : undefined;
}

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);
/** Not brotli 11: it costs 60 times the CPU for 12% fewer bytes. */
const COMPRESS: Record<Encoding, (raw: Buffer) => Promise<Buffer>> = {
  br: (raw) => brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
  gzip: (raw) => gz(raw),
};

interface Compressed {
  body: Buffer;
  stable: boolean;
}

export interface Compressor {
  get(file: string, version: string, versionOf: (file: string) => Promise<string>, encoding: Encoding): Promise<Compressed>;
}

export function createCompressor(maxBytes: number): Compressor {
  const done = new Map<string, Buffer>();
  const running = new Map<string, Promise<Compressed>>();
  let held = 0;
  // One at a time: zlib shares its thread pool with fs and dns.
  let turn: Promise<unknown> = Promise.resolve();

  function keep(key: string, body: Buffer): void {
    done.set(key, body);
    held += body.length;
    for (const [k, b] of done) {
      if (held <= maxBytes) break;
      done.delete(k);
      held -= b.length;
    }
  }

  return {
    async get(file, version, versionOf, encoding) {
      const key = `${encoding} ${version}`;
      const hit = done.get(key);
      if (hit) {
        done.delete(key);
        done.set(key, hit);
        return { body: hit, stable: true };
      }
      let job = running.get(key);
      if (!job) {
        job = turn.then(async () => {
          const raw = await readFile(file);
          const stable = (await versionOf(file)) === version;
          const body = await COMPRESS[encoding](raw);
          if (stable) keep(key, body);
          return { body, stable };
        });
        turn = job.catch(() => undefined);
        running.set(key, job);
        const forget = () => running.delete(key);
        job.then(forget, forget);
      }
      return job;
    },
  };
}
