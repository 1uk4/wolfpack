import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_NAME_HEADER, SubmitBodySchema } from "@wolfpack/protocol";
import { diagramPath } from "../../diagrams.js";
import { AttachmentError, loadAttachment, storeAttachment } from "../attachments.js";
import { HttpError } from "../http-error.js";
import type { RouteDef } from "../router.js";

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
export function messagesRoutes(): RouteDef[] {
  return [
    {
      key: "POST /v1/threads/:id/submit",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        await svc.assertOpen(t);
        const body = SubmitBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {input, whenBusy: steer|followUp|reject}");
        const refs = body.data.attachments ?? [];
        if (body.data.input.trim() === "" && refs.length === 0) throw new HttpError("invalid_request", "input is required");
        // The owner is active this hour: the clock the promote pass ages topics by. Never fails a submit.
        if (svc.opts.den) { try { svc.memory.recordOwnerMessage(svc.opts.den); } catch { /* best effort */ } }
        // A subagent's messages from the operator go through its manager: ledger, resume, state.
        const subagents = svc.threads.subagents();
        if (t.isChild && subagents) return c.json(200, await subagents.submitFromOwner(t.summary.id, body.data.input, body.data.whenBusy, refs));
        // Folder workspace: threads share one folder, parallel turns are allowed but each is told (ADR 0119 §5).
        const parallel = svc.opts.capabilities?.isolate === false && t.status() !== "busy" ? await svc.parallelFolderNotice(t) : "";
        const ack = await t.submit(parallel + body.data.input, body.data.whenBusy, refs, { fromOwner: true });
        if (!t.isChild && t.summary.kind !== "process") svc.classifierOwnerMessage(t.summary.id, body.data.input); // only a message that was accepted
        return c.json(200, ack);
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
        const subagents = svc.threads.subagents();
        if (t.isChild && subagents) await subagents.abortFromOwner(t.summary.id);
        else await t.abort();
        return c.json(200, { ok: true });
      },
    },
  ];
}
