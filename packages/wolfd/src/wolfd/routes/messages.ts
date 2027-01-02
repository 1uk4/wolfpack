import { channel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_NAME_HEADER,
  SubmitBodySchema,
  WolfSendArgsSchema,
  type AttachmentRef,
  type SubmitAck,
  type WolfSendResult,
} from "@wolfpack/protocol";
import { diagramPath } from "../../diagrams.js";
import { AttachmentError, loadAttachment, storeAttachment } from "../threads/attachments.js";
import { HttpError } from "../http-error.js";
import { memory } from "../adapters/memory.js";
import type { SubmitOpts } from "../threads/queue/owner-queue.js";
import type { ThreadRuntime } from "../threads/thread.js";
import { loadHomeSettings } from "../threads/threads.js";
import type { WolfdContext } from "../wolfd-context.js";
import { named } from "../diagnostics.js";
import type { RouteDef } from "./router.js";

const submits = channel("wolfpack:wolf.submit");

/**
 * Read a raw body, failing once it exceeds `max` bytes. The request is not destroyed: the handler drains the rest
 * (see HttpError.drain) so the error response still reaches the client.
 */
function readBytes(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    const done = (fn: () => void) => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      fn();
    };
    const onData = (c: Buffer) => {
      n += c.length;
      if (n > max) {
        done(() => reject(new HttpError("invalid_request", `attachment too large (limit ${max} bytes)`, n)));
      } else chunks.push(c);
    };
    const onEnd = () => done(() => resolve(Buffer.concat(chunks)));
    const onError = (e: Error) => done(() => reject(e));
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

async function submitAsOwner(
  svc: WolfdContext,
  t: ThreadRuntime,
  input: string,
  whenBusy: "steer" | "followUp" | "reject",
  refs: readonly AttachmentRef[],
  extra: Pick<SubmitOpts, "requestId" | "ackOnAccept"> = {},
): Promise<SubmitAck> {
  // The owner is active this hour: the clock the promote pass ages topics by. Never fails a submit.
  if (svc.opts.den) {
    try {
      svc.memory.recordOwnerMessage(svc.opts.den);
    } catch {
      /* best effort */
    }
  }
  if (t.isChild) return t.submit(input, whenBusy, refs, { origin: "owner" }); // a child's thread hands it to its manager (ledger, resume, state)
  // Folder workspace: threads share one folder, parallel turns are allowed but each is told (ADR 0119 §5).
  const parallel = svc.opts.capabilities?.isolate === false && t.status() !== "busy" ? await svc.parallelFolderNotice(t) : "";
  const ack = await t.submit(parallel + input, whenBusy, refs, { origin: "owner", typed: [input], ...extra });
  if (t.summary.kind !== "process") svc.classifierOwnerMessage(t.summary.id, input); // only a message that was accepted
  return ack;
}

/** Accepted gap: a lost acknowledgement plus a replaced session.sqlite within 24 hours can deliver a message twice. */
async function takeSend(svc: WolfdContext, key: string, text: string): Promise<WolfSendResult> {
  try {
    const home = svc.threads.home();
    if (!(await home.hasRequest(key))) {
      const steer = !svc.opts.den || loadHomeSettings(svc.opts.den).steer !== false;
      await submitAsOwner(svc, home, text, steer ? "steer" : "followUp", [], { requestId: key, ackOnAccept: true });
    }
    return { outcome: "accepted" };
  } catch (e) {
    // Temporary (chat off, engine error): the hub tries again. Only the code is logged, an engine message may quote the input.
    svc.opts.onError?.(new Error(`a sent message was not taken (${e instanceof HttpError ? e.code : "error"})`));
    return { outcome: "unavailable" };
  }
}

export function messagesRoutes(): RouteDef[] {
  const sending = new Map<string, Promise<WolfSendResult>>();
  return [
    {
      key: "POST /v1/threads/:id/submit",
      handler: async (c) => {
        const { params, svc, req, res } = c;
        const t = svc.checkThread(params.id);
        if (submits.hasSubscribers) submits.publish({ req, res, thread: t.summary.id });
        return memory().shareWorkReads(async () => {
          if (t.summary.kind !== "loop") await named("work-item-open", t.summary.id, () => svc.assertOpen(t));
          const body = SubmitBodySchema.safeParse(await c.body());
          if (!body.success) throw new HttpError("invalid_request", "body must be {input, whenBusy: steer|followUp|reject}");
          const refs = body.data.attachments ?? [];
          if (body.data.input.trim() === "" && refs.length === 0) throw new HttpError("invalid_request", "input is required");
          const ack = await submitAsOwner(svc, t, body.data.input, body.data.whenBusy, refs);
          if (submits.hasSubscribers) submits.publish({ req, thread: t.summary.id, conversation: String(t.conv.id), ack });
          return c.json(200, ack);
        });
      },
    },
    {
      key: "POST /v1/wolves/:name/send",
      wolfScoped: true,
      // workerd's local call for a send key (the wolf.send command). The outcome travels in a 200; the text is never logged.
      handler: async (c) => {
        const b = WolfSendArgsSchema.safeParse(await c.body());
        if (!b.success || b.data.wolf !== c.params.name) return c.json(200, { outcome: "refused" } satisfies WolfSendResult);
        const key = `send:${b.data.requestId}`; // apart from other requestIds in the home conversation
        // Two copies at once: the second shares the first's answer, before either can supersede a card twice.
        let run = sending.get(key);
        if (!run) {
          run = takeSend(c.svc, key, b.data.text).finally(() => sending.delete(key));
          sending.set(key, run);
        }
        return c.json(200, await run);
      },
    },
    {
      key: "POST /v1/threads/:id/attachments",
      handler: async (c) => {
        const { req, params, svc } = c;
        const den = svc.opts.den;
        try {
          svc.checkThread(params.id);
          if (!den) throw new HttpError("invalid_request", "this wolf has no den to store attachments in");
        } catch (e) {
          // The body is unread: let the client finish writing and read the error.
          throw e instanceof HttpError ? new HttpError(e.code, e.message, 0) : e;
        }
        const declared = Number(req.headers["content-length"]);
        if (Number.isFinite(declared) && declared > ATTACHMENT_MAX_BYTES) {
          throw new HttpError("invalid_request", `attachment too large (limit ${ATTACHMENT_MAX_BYTES} bytes)`, 0);
        }
        const bytes = await readBytes(req, ATTACHMENT_MAX_BYTES);
        const rawName = req.headers[ATTACHMENT_NAME_HEADER.toLowerCase()];
        let name: string | undefined;
        try {
          name = typeof rawName === "string" ? decodeURIComponent(rawName) : undefined;
        } catch {
          name = undefined;
        }
        try {
          return c.json(201, storeAttachment(den!, params.id, bytes, req.headers["content-type"] ?? "", name));
        } catch (e) {
          if (e instanceof AttachmentError) throw new HttpError("invalid_request", e.message);
          throw e;
        }
      },
    },
    {
      key: "GET /v1/threads/:id/attachments/:attachmentId",
      handler: (c) => {
        const { res, params, svc } = c;
        svc.checkThread(params.id);
        if (!svc.opts.den) throw new HttpError("not_found", `unknown attachment ${params.attachmentId}`);
        let file;
        try {
          file = loadAttachment(svc.opts.den, params.id, params.attachmentId);
        } catch (e) {
          // loadAttachment only accepts a UUID that names a file in this thread's directory: no traversal.
          if (e instanceof AttachmentError) throw new HttpError("not_found", e.message);
          throw e;
        }
        res.writeHead(200, {
          "Content-Type": file.mimeType,
          "Content-Length": file.bytes.length,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        });
        res.end(file.bytes);
      },
    },
    {
      key: "GET /v1/threads/:id/diagrams/:diagramId",
      handler: (c) => {
        const { res, params, svc } = c;
        svc.checkThread(params.id);
        // By id only: diagramPath accepts exactly a published `viz-<slug>-<ms>.png` of this wolf's viz dir, never a path.
        const file = svc.opts.den ? diagramPath(svc.opts.den, params.diagramId, svc.opts.env) : undefined;
        if (!file) throw new HttpError("not_found", `unknown diagram ${params.diagramId}`);
        const bytes = readFileSync(file);
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": bytes.length,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        });
        res.end(bytes);
      },
    },
    {
      key: "DELETE /v1/threads/:id/submissions/:messageId",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        if (!/^[1-9]\d*$/.test(params.messageId)) throw new HttpError("not_found", `submission ${params.messageId}`);
        // A subagent's owner messages go through its manager (submitFromOwner), not this thread's engine queue: nothing here to take back.
        if (t.isChild && svc.threads.subagents()) throw new HttpError("conflict", "a subagent's queued messages cannot be withdrawn");
        await t.withdraw(params.messageId);
        return c.json(200, { ok: true });
      },
    },
    {
      key: "POST /v1/threads/:id/abort",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        await t.abort({ fromOwner: true });
        return c.json(200, { ok: true });
      },
    },
  ];
}
