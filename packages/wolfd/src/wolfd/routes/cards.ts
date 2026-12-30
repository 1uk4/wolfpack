import { AnswerCardBodySchema, BindCardTextBodySchema, CardNoteBodySchema, SaveCardPageBodySchema, SubmitCardBodySchema } from "@wolfpack/protocol";
import { isToolAskCall } from "../connections/ask-host.js";
import { HttpError } from "../http-error.js";
import type { ThreadRuntime } from "../threads/thread.js";
import type { RouteDef } from "./router.js";

/** A wolf can reach these routes, so none of them may settle a waiting call: the owner decides on the hub, signed in. */
function refuseToolAsk(t: ThreadRuntime, callId: string): void {
  if (t.isClassifierCard(callId) && isToolAskCall(callId))
    throw new HttpError("invalid_request", "this row is decided by the owner with its own buttons; it cannot be answered or dismissed here");
}

export function cardsRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves/:name/cards",
      wolfScoped: true,
      handler: (c) => c.json(200, { cards: c.svc.pendingCards() }),
    },
    {
      key: "POST /v1/threads/:id/cards/:callId/answer",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        refuseToolAsk(t, params.callId);
        await svc.assertOpen(t);
        const body = AnswerCardBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {answers: {<fieldId>: {value, other?}}, tool?}");
        if (t.isClassifierCard(params.callId) && svc.handoffRows.owns(params.callId))
          return c.json(200, await svc.handoffRows.answer(params.callId, body.data.answers, body.data.tool));
        if (t.isClassifierCard(params.callId)) return c.json(200, await svc.answerClassifierCard(t, params.callId, body.data.answers, body.data.tool));
        return c.json(200, await t.answerCard(params.callId, body.data.answers, body.data.tool));
      },
    },
    {
      key: "GET /v1/threads/:id/cards/:callId",
      handler: (c) => {
        const card = c.svc.checkThread(c.params.id).cards.get(c.params.callId);
        if (!card) throw new HttpError("not_found", `no pending card ${c.params.callId.slice(0, 64)}`);
        return c.json(200, card);
      },
    },
    {
      key: "PUT /v1/threads/:id/cards/:callId/pages/:page/draft",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        await svc.assertOpen(t);
        const body = SaveCardPageBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {answers, goto?, stepsKey?}");
        t.saveCardPage(params.callId, Number(params.page), body.data);
        return c.json(200, { accepted: true });
      },
    },
    {
      key: "PUT /v1/threads/:id/cards/:callId/note",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        await svc.assertOpen(t);
        const body = CardNoteBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {text?, attachments?: string[]}");
        t.putCardNote(params.callId, body.data);
        return c.json(200, { accepted: true });
      },
    },
    {
      key: "POST /v1/threads/:id/cards/:callId/submit",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        await svc.assertOpen(t);
        const body = SubmitCardBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {answers?, note?: {text?, attachments?}, stepsKey?, tool?}");
        return c.json(200, await t.submitCard(params.callId, body.data));
      },
    },
    {
      key: "POST /v1/threads/:id/cards/:callId/questions/:qid/text",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        await svc.assertOpen(t);
        const body = BindCardTextBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {text?, attachments?: string[]} with at least one non-blank");
        t.bindCardText(
          params.callId,
          params.qid,
          body.data.text ?? "",
          body.data.attachments,
          body.data.others ? { picked: body.data.picked ?? [], others: body.data.others } : undefined,
          body.data.stepsKey,
        );
        return c.json(200, { accepted: true });
      },
    },
    {
      key: "POST /v1/threads/:id/cards/:callId/skip",
      handler: async (c) => {
        const { params, svc } = c;
        const t = svc.checkThread(params.id);
        refuseToolAsk(t, params.callId);
        // A closed thread's card is only cleared: nothing reaches the model.
        const closed = await svc.assertOpen(t).then(
          () => false,
          (e: unknown) => {
            if (e instanceof HttpError && e.code === "thread_closed") return true;
            throw e;
          },
        );
        if (closed) return c.json(200, t.dismissCard(params.callId));
        if (t.isClassifierCard(params.callId) && svc.handoffRows.owns(params.callId))
          return c.json(200, await svc.handoffRows.answer(params.callId, undefined));
        if (t.isClassifierCard(params.callId)) return c.json(200, await svc.answerClassifierCard(t, params.callId, undefined));
        return c.json(200, await t.skipCard(params.callId));
      },
    },
  ];
}
