/** Wolf-to-wolf messages (work-wolfpack-5lTvLWP): a wolf's host posts and promotes; the owner alone lists and decides. */
import { CreateWolfMessageBodySchema, DeclineWolfMessageBodySchema, WOLF_MESSAGE_STATUSES, type WolfMessageStatus } from "@wolfpack/protocol";
import { HubError, requestForbidden } from "../errors.js";
import { writeActor } from "../actor.js";
import { parseBody, send } from "../http.js";
import type { Handler } from "../router.js";

export const MESSAGE_ROUTE_NAMES = ["hubPostWolfMessage", "hubListMessages", "hubSendMessage", "hubDeclineMessage", "hubPromoteMessage"] as const;
type Name = (typeof MESSAGE_ROUTE_NAMES)[number];

const decide: Handler = async (ctx, { req, res, params, identity, m }) => {
  const { writeWork, wolfMessages, announceMessageDecided, readBody } = ctx;
  if (identity?.kind === "worker") throw requestForbidden("only the owner can send or decline a message");
  ctx.gates.ownerCaller(identity);
  const send_ = m.name === "hubSendMessage";
  const reason = send_ ? undefined : parseBody(DeclineWolfMessageBodySchema, await readBody(req)).reason?.trim() || undefined;
  const actor = writeActor(req);
  const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
  const out = await writeWork(actor, () => wolfMessages.decideMessage(params.id, send_ ? "sent" : "declined", by, reason));
  if (out.changed) await announceMessageDecided(out);
  return send(res, 200, { message: out.message });
};

export function createHubMessageRoutes(): Record<Name, Handler> {
  return {
    hubPostWolfMessage: async (ctx, { req, res, params }) => {
      const { writeWork, wolfMessages, registry, readBody } = ctx;
      const wolves = registry.list("wolves") as { name: string; status?: string }[];
      const known = (n: string): void => {
        if (!wolves.some((w) => w.name === n && w.status === "active")) throw new HubError("not_found", `unknown wolf ${n.slice(0, 80)}`);
      };
      const body = parseBody(CreateWolfMessageBodySchema, await readBody(req));
      const from = params.name;
      known(from);
      const actor = ctx.gates.wolfActorFor(writeActor(req), from);
      // A machine token may write for any wolf it hosts; an operator token may not post as a wolf at all.
      if (actor.id !== from) throw requestForbidden("only the wolf's own machine can send its messages");
      known(body.to);
      if (body.to === from) throw new HubError("invalid_request", "a wolf cannot send a message to itself");
      if (body.thread !== `${from}/home`) throw new HubError("invalid_request", `only the home thread (${from}/home) can send messages to another wolf`);
      const message = await writeWork(actor, () => wolfMessages.create({ from, to: body.to, text: body.text, fromThread: body.thread }));
      return send(res, 201, { message });
    },
    hubListMessages: async (ctx, { res, url, identity }) => {
      if (identity?.kind === "worker") throw requestForbidden("only the owner can read the messages");
      ctx.gates.ownerCaller(identity);
      const status = url.searchParams.get("status") ?? undefined;
      if (status !== undefined && !(WOLF_MESSAGE_STATUSES as readonly string[]).includes(status))
        throw new HubError("invalid_request", `status must be one of ${WOLF_MESSAGE_STATUSES.join(", ")}`);
      const limit = Number(url.searchParams.get("limit") ?? 100);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new HubError("invalid_request", "limit must be 1 to 200");
      const wolf = url.searchParams.get("wolf") ?? undefined;
      return send(res, 200, { messages: ctx.wolfMessages.list({ wolf, status: status as WolfMessageStatus | undefined, limit }), live: true });
    },
    hubSendMessage: decide,
    hubDeclineMessage: decide,
    hubPromoteMessage: async (ctx, { req, res, params }) => {
      const { writeWork, wolfMessages, bus } = ctx;
      // One answer for an unknown id and another wolf's message, so ids cannot be probed.
      const refused = () => requestForbidden("only the sender's machine can ask for approval");
      const from = wolfMessages.senderOf(params.id);
      if (from === undefined) throw refused();
      let actor: ReturnType<typeof writeActor>;
      try {
        actor = ctx.gates.wolfActorFor(writeActor(req), from);
      } catch {
        throw refused();
      }
      if (actor.id !== from) throw refused();
      const { filed, ...out } = await writeWork(actor, () => wolfMessages.promote(params.id));
      if (filed) {
        bus.emit({ type: "work-request-changed", requestId: out.request.id, kind: "message", status: "pending" });
        bus.requestFiled(out.request);
      }
      return send(res, 200, out);
    },
  };
}
