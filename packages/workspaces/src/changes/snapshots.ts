import { access, lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

/** True when abs's parent directory, with symlinks resolved, stays under root's real path. A missing parent is checked at its nearest existing ancestor. */
export async function underRoot(root: string, abs: string): Promise<boolean> {
  try {
    const base = await realpath(root);
    let dir = dirname(abs);
    for (;;) {
      try {
        dir = await realpath(dir);
        break;
      } catch {
        const up = dirname(dir);
        if (up === dir) return false;
        dir = up;
      }
    }
    return dir === base || dir.startsWith(base + sep);
  } catch {
    return false;
  }
}

/** Files over 1 MB, or whose first 8000 bytes hold a NUL byte, count as binary: they get no text pre-image and no counts. */
export const MAX_TEXT_BYTES = 1024 * 1024;

/** One safe path segment for a thread or set id. Thread ids contain "/" (<name>/home), so the raw id cannot name a directory. */
export function encodeSegment(id: string): string {
  return encodeURIComponent(id).replace(/^\./, "%2E");
}

export type PreImage = { kind: "absent" } | { kind: "binary" } | { kind: "text"; path: string };

export function isBinaryBuffer(buf: Buffer): boolean {
  return buf.length > MAX_TEXT_BYTES || buf.subarray(0, 8000).includes(0);
}

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

/** First-touch pre-images under <denDir>/changes/<threadId>/<setId>/{pre,absent,binary}/<rel>. */
export function createSnapshots(denDir: string) {
  const threadDir = (t: string) => join(denDir, "changes", encodeSegment(t));
  const setDir = (t: string, s: string) => join(threadDir(t), encodeSegment(s));
  const inflight = new Map<string, Promise<void>>();
  const lost = new Set<string>();

  async function read(threadId: string, setId: string, rel: string): Promise<PreImage | undefined> {
    const d = setDir(threadId, setId);
    if (await exists(join(d, "absent", rel))) return { kind: "absent" };
    if (await exists(join(d, "binary", rel))) return { kind: "binary" };
    const p = join(d, "pre", rel);
    if (await exists(p)) return { kind: "text", path: p };
    return undefined;
  }

  async function write(threadId: string, setId: string, rel: string, content: Buffer | null) {
    const d = setDir(threadId, setId);
    const bucket = content === null ? "absent" : isBinaryBuffer(content) ? "binary" : "pre";
    const p = join(d, bucket, rel);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bucket === "pre" ? content! : "");
  }

  /** Snapshot a file once per set. Returns true when this call took the snapshot. */
  async function take(
    threadId: string,
    setId: string,
    rel: string,
    abs: string,
    content?: Buffer | null,
    opts?: { root?: string; signal?: { aborted: boolean } },
  ): Promise<boolean> {
    const gone = () => opts?.signal?.aborted === true;
    const key = `${threadId}/${setId}/${rel}`;
    while (inflight.has(key)) await inflight.get(key);
    if (gone() || (content === undefined && lost.has(key))) return false;
    if (await read(threadId, setId, rel)) return false;
    let done!: () => void;
    inflight.set(
      key,
      new Promise<void>((r) => {
        done = r;
      }),
    );
    try {
      if (opts?.root && !(await underRoot(opts.root, abs))) return false;
      if (content !== undefined) {
        await write(threadId, setId, rel, content);
        return true;
      }
      let buf: Buffer | null = null;
      try {
        const st = await lstat(abs);
        if (st.isSymbolicLink()) return false; // symlinks are never snapshotted
        if (st.isFile()) {
          if (st.size > MAX_TEXT_BYTES) {
            if (gone()) return false;
            const d = join(setDir(threadId, setId), "binary", rel);
            await mkdir(dirname(d), { recursive: true });
            await writeFile(d, "");
            return true;
          }
          buf = await readFile(abs);
        }
      } catch (e) {
        const { code } = e as NodeJS.ErrnoException;
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          lost.add(key);
          return false;
        }
        buf = null;
      }
      if (gone()) return false; // the write went ahead while we read: this may be post-write content
      await write(threadId, setId, rel, buf);
      return true;
    } finally {
      inflight.delete(key);
      done();
    }
  }

  return {
    read,
    take,
    /** Forget a snapshot so the next take re-reads it. */
    async drop(threadId: string, setId: string, rel: string) {
      const d = setDir(threadId, setId);
      for (const b of ["pre", "absent", "binary"]) await rm(join(d, b, rel), { force: true });
    },
    clearThread: (threadId: string) => rm(threadDir(threadId), { recursive: true, force: true }),
  };
}
