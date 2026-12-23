// Image attachments in the composer: a precheck, one chip per file (uploading, ready, error), and only ready refs go out.
import type { Attachment } from "@wolfpack/protocol";
// The dependency-free subpath the server side already uses: one source for the limits and the accepted types.
import { ATTACHMENT_IMAGE_TYPES, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_PER_SUBMIT } from "@wolfpack/protocol/attachments";

/** The file picker's accept list. */
export const PICKER_ACCEPT = ATTACHMENT_IMAGE_TYPES.join(",");

export type Precheck = { ok: true } | { ok: false; reason: string };

/** Whether one file may be uploaded, given how many chips the message already holds. */
export function precheck(file: Pick<File, "type" | "size">, held: number): Precheck {
  if (file.size === 0) return { ok: false, reason: "The file is empty." };
  if (!(ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, reason: file.type.startsWith("image/") ? "Only PNG, JPEG, GIF and WebP images can be attached." : "Only images can be attached." };
  }
  if (file.size > ATTACHMENT_MAX_BYTES) return { ok: false, reason: "Larger than 5 MiB." };
  if (held >= ATTACHMENT_MAX_PER_SUBMIT) return { ok: false, reason: `At most ${ATTACHMENT_MAX_PER_SUBMIT} images per message.` };
  return { ok: true };
}

export interface Chip {
  key: string;
  name: string;
  status: "uploading" | "ready" | "error";
  error?: string;
  /** Set when ready. */
  attachment?: Attachment;
  /** The local bytes, for the thumbnail. */
  blob?: Blob;
}

/** Bytes of images this page uploaded, by attachment id: the SDK serves metadata only, so a thumbnail needs the local copy. */
const local = new Map<string, Blob>();
/** At most this many uploaded images are kept for thumbnails, oldest evicted first. */
export const LOCAL_MAX = 50;
/** Keeps bytes under an attachment id, as an upload does (dev samples and tests). */
export function rememberLocalBlob(id: string, blob: Blob): void {
  local.set(id, blob);
  if (local.size > LOCAL_MAX) local.delete(local.keys().next().value!);
}
export const localBlob = (id: string): Blob | undefined => local.get(id);

/** Bytes fetched from the server for older sent images, by attachment id, for this page session: at most this many, oldest evicted first. */
export const FETCHED_MAX = 50;
const fetched = new Map<string, Promise<Blob>>();

/** An answer that is not image bytes: an error or page body (JSON, HTML, text) served with a 200, e.g. by a proxy. */
const notImageBytes = (b: Blob): boolean => /^(application\/json|text\/)/i.test(b.type);

/** The bytes of a sent image: read once per id (concurrent callers share the read); a failed read, or one that returned a JSON/HTML/text body instead of bytes, is rejected and forgotten so a later render may retry. */
export function fetchedBlob(id: string, read: (id: string) => Promise<Blob>): Promise<Blob> {
  const hit = fetched.get(id);
  if (hit) return hit;
  const p = read(id).then((b) => {
    if (notImageBytes(b)) throw new Error(`attachment ${id}: got ${b.type}, not image bytes`);
    return b;
  });
  fetched.set(id, p);
  if (fetched.size > FETCHED_MAX) fetched.delete(fetched.keys().next().value!);
  p.catch(() => {
    if (fetched.get(id) === p) fetched.delete(id);
  });
  return p;
}

export interface Attachments {
  items(): readonly Chip[];
  subscribe(fn: () => void): () => void;
  add(files: readonly File[]): void;
  remove(key: string): void;
  /** Ready refs to send, `[]` when there are none; null while a chip uploads or failed (nothing is sent until it is ready or removed). */
  take(): Attachment[] | null;
  /** Takes the chips out after a send. */
  clear(): void;
  /** Puts the attachments of a refused send back as ready chips. */
  restore(list: readonly Attachment[]): void;
}

export function createAttachments(upload: (file: File) => Promise<Attachment>): Attachments {
  let chips: Chip[] = [];
  let seq = 0;
  const subs = new Set<() => void>();
  const set = (next: Chip[]) => {
    chips = next;
    subs.forEach((f) => f());
  };
  const patch = (key: string, p: Partial<Chip>) => set(chips.map((c) => (c.key === key ? { ...c, ...p } : c)));
  return {
    items: () => chips,
    subscribe: (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    add(input) {
      // The same file listed twice in one event (clipboard items and files, a drop seen by two listeners) is one chip.
      const same = (g: Blob & { name?: string }, f: File) =>
        g === f || (g.name === f.name && g.size === f.size && g.type === f.type && (g as File).lastModified === f.lastModified);
      // Also skips a file that already has a chip here (a drop or paste seen twice in separate calls).
      const files = input.filter((f, i) => input.findIndex((g) => same(g, f)) === i && !chips.some((c) => c.blob && same(c.blob, f)));
      let held = chips.filter((c) => c.status !== "error").length;
      const added: Chip[] = [];
      const starts: Array<[string, File]> = [];
      for (const f of files) {
        const key = `a${++seq}`;
        const verdict = precheck(f, held);
        if (verdict.ok) {
          held++;
          added.push({ key, name: f.name, status: "uploading", blob: f });
          starts.push([key, f]);
        } else added.push({ key, name: f.name, status: "error", error: verdict.reason });
      }
      set([...chips, ...added]);
      for (const [key, f] of starts) {
        upload(f).then(
          (attachment) => {
            if (!chips.some((c) => c.key === key)) return;
            local.set(attachment.id, f);
            if (local.size > LOCAL_MAX) local.delete(local.keys().next().value!);
            patch(key, { status: "ready", attachment });
          },
          (e: unknown) => {
            if (chips.some((c) => c.key === key)) patch(key, { status: "error", error: e instanceof Error ? e.message : "Upload failed." });
          },
        );
      }
    },
    remove: (key) => set(chips.filter((c) => c.key !== key)),
    take() {
      if (chips.some((c) => c.status !== "ready")) return null;
      return chips.map((c) => c.attachment!);
    },
    clear: () => set([]),
    restore(list) {
      const have = new Set(chips.map((c) => c.attachment?.id));
      const back = list
        .filter((a) => !have.has(a.id))
        .map((a): Chip => ({ key: `a${++seq}`, name: a.name, status: "ready", attachment: a, ...(local.has(a.id) ? { blob: local.get(a.id)! } : {}) }));
      set([...back, ...chips]);
    },
  };
}
