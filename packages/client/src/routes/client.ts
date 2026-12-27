import { V1Core, type CallArgs, type CallOptions, type V1ClientOptions } from "../transport/request.js";
import { ATTACHMENT_NAME_HEADER, commandResultOf, kbSearchHubFirst, type Attachment, type KbSearchBody, type KbSearchResult } from "@wolfpack/protocol";
import { ops, type Op } from "./ops.js";

type Rest<A> = [A] extends [void]
  ? [args?: void, opts?: CallOptions]
  : void extends A
    ? [args?: Exclude<A, void>, opts?: CallOptions]
    : [args: A, opts?: CallOptions];
type Bound<O> = O extends Op<infer A, infer R> ? (O extends { kind: "sse" } ? never : (...a: Rest<A>) => Promise<R>) : never;
type Streamed<O> = O extends Op<infer A, infer R> ? (...a: Rest<A>) => AsyncGenerator<R> : never;

type Api<T> = { [NS in keyof T]: { [K in keyof T[NS]]: T[NS][K] extends { kind: "sse" } ? Streamed<T[NS][K]> : Bound<T[NS][K]> } };
type KbNearest = { kb: { nearest(args: { body: KbSearchBody }, opts?: CallOptions): Promise<KbSearchResult> } };
/** `attachments.bytes`: the raw bytes of a thread's attachment as a Blob (GET /v1/threads/:id/attachments/:attachmentId, relayed by the hub). Throws the usual V1ClientError. */
type AttachmentBytes = {
  bytes(args: { path: { id: string; attachmentId: string } }, opts?: CallOptions): Promise<Blob>;
  /** POST /v1/threads/:id/attachments: the file's raw bytes (Content-Type = mime, name in the attachment-name header); returns the stored attachment. */
  uploadToThread(args: { path: { id: string }; body: Blob | Uint8Array; name: string; mime: string }, opts?: CallOptions): Promise<Attachment>;
};
/** `frames.file`: a wolf's frame file (GET /v1/wolves/:name/frame-file?path=, relayed by the hub) as a Blob. */
type FrameBytes = {
  file(args: { path: { name: string }; query: { path: string } }, opts?: CallOptions): Promise<Blob>;
  /** `file` as a conditional GET: pass `ifNoneMatch` (the etag of the copy held); a 304 answers `notModified: true`. */
  fileConditional(args: { path: { name: string }; query: { path: string } }, opts?: CallOptions): Promise<{ blob: Blob; etag?: string; notModified: boolean }>;
};
/** `diagrams.bytes`: a diagram the agent drew into a thread (GET /v1/threads/:id/diagrams/:diagramId) as a Blob. */
type DiagramBytes = { bytes(args: { path: { id: string; diagramId: string } }, opts?: CallOptions): Promise<Blob> };
export type V1Api = Omit<Api<typeof ops>, "attachments"> & {
  attachments: Api<typeof ops>["attachments"] & AttachmentBytes;
  frames: FrameBytes;
  diagrams: DiagramBytes;
} & KbNearest;

/**
 * `kb.nearest`: `kb.search` on the hub, and when the hub cannot be reached (no answer, timeout, 5xx; never a 4xx) the `mirror` search the
 * caller injected (`V1ClientOptions.mirror`, normally `@wolfpack/kb-read/client`'s `mirrorSearch`), same hit shape with `source: "mirror"`.
 * Without a `mirror` there is no fallback and the hub's failure is thrown. The rule itself is `kbSearchHubFirst` in @wolfpack/protocol.
 */
const withAnchorless = (a: { body: KbSearchBody }) => ({ body: { ...a.body, excludeAnchored: true } });
export function withNearest<T extends { kb: { search(args: { body: KbSearchBody }, opts?: CallOptions): Promise<{ hits: KbSearchResult["hits"] }> } }>(
  api: T,
  mirror?: V1ClientOptions["mirror"],
): T & KbNearest {
  const nearest = (args: { body: KbSearchBody }, o?: CallOptions): Promise<KbSearchResult> =>
    mirror
      ? kbSearchHubFirst(
          () => api.kb.search(withAnchorless(args), o) as never,
          () => mirror(withAnchorless(args).body),
        )
      : api.kb.search(args, o).then((r) => ({ hits: r.hits, source: "hub" as const }));
  Object.assign(api.kb, { nearest });
  return api as T & KbNearest;
}

/** Typed /v1 client: `client.work.list({query})`, `client.threads.get({path: {id}})`. One method per route, see ops.ts. */
export function createV1Client(opts: V1ClientOptions): V1Api {
  const core = new V1Core(opts);
  const api: Record<string, Record<string, unknown>> = {};
  for (const [ns, group] of Object.entries(ops)) {
    api[ns] = {};
    for (const [name, o] of Object.entries(group as Record<string, Op<unknown, unknown>>)) {
      api[ns]![name] =
        o.kind === "sse"
          ? (args?: CallArgs, extra?: CallOptions) => core.stream(o.method, o.path, { ...args, ...extra })
          : (args?: CallArgs, extra?: CallOptions) => core.call(o.method, o.path, { ...args, ...extra });
    }
  }
  // A machine command the hub could not deliver (409 not_sent_*) or that got no answer (504 timeout) is a result the caller shows, not an
  // error: the hub sends it as an envelope whose `error.details` is the CommandResponse.
  api.machines!.command = (args?: CallArgs, extra?: CallOptions) =>
    core.call(ops.machines.command.method, ops.machines.command.path, { ...args, ...extra }, { accept: [409, 504], shape: commandResultOf });
  Object.assign(api.attachments!, {
    bytes: (args: { path: { id: string; attachmentId: string } }, o?: CallOptions) =>
      core.bytes(`/v1/threads/${encodeURIComponent(args.path.id)}/attachments/${encodeURIComponent(args.path.attachmentId)}`, o),
    uploadToThread: (args: { path: { id: string }; body: Blob | Uint8Array; name: string; mime: string }, o?: CallOptions) =>
      core.upload(
        `/v1/threads/${encodeURIComponent(args.path.id)}/attachments`,
        args.body,
        { "Content-Type": args.mime, ...(args.name ? { [ATTACHMENT_NAME_HEADER]: encodeURIComponent(args.name) } : {}) },
        o,
      ),
  });
  api.diagrams = {
    bytes: (args: { path: { id: string; diagramId: string } }, o?: CallOptions) =>
      core.bytes(`/v1/threads/${encodeURIComponent(args.path.id)}/diagrams/${encodeURIComponent(args.path.diagramId)}`, o),
  };
  api.frames = {
    fileConditional: (args: { path: { name: string }; query: { path: string } }, o?: CallOptions) =>
      core.bytesMeta(`/v1/wolves/${encodeURIComponent(args.path.name)}/frame-file?path=${encodeURIComponent(args.query.path)}`, o),
    file: (args: { path: { name: string }; query: { path: string } }, o?: CallOptions) =>
      core.bytes(`/v1/wolves/${encodeURIComponent(args.path.name)}/frame-file?path=${encodeURIComponent(args.query.path)}`, o),
  };
  return withNearest(api as unknown as Omit<V1Api, "kb"> & { kb: Omit<V1Api["kb"], "nearest"> }, opts.mirror) as unknown as V1Api;
}
