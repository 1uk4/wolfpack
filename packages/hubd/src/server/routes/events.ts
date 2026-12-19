import { EventsQuerySchema, type EventScope } from "@wolfpack/protocol";
import { parseBody } from "../http.js";
import type { Handler } from "../router.js";

export const EVENTS_ROUTE_NAMES = ["hubEvents"] as const;
type Name = (typeof EVENTS_ROUTE_NAMES)[number];

const h0: Handler = async (ctx, { req, res, url, identity, tokenId }) => {
      const hdr = req.headers["last-event-id"];
      const cursor = (Array.isArray(hdr) ? hdr[0] : hdr)?.trim() || url.searchParams.get("from")?.trim() || undefined;
      // Activity frames: opt-in (?activity=1) AND a console/browser (device or owner) token. Worker tokens never get them.
      // TODO(multi-person): devices belong to the owner, who sees every domain; when a device can belong to another person,
      // filter frames per domain with domainsOf(identity).
      const wantsActivity = url.searchParams.get("activity") === "1" && !!identity && (identity.kind === "console" || identity.kind === "browser");
      // Query filters (400 before the stream opens) and the token's event scope: worker = wolf; console/browser = device (its row
      // equals owner's); no identity (auth off) = owner; any other kind = deny (null scope: only `resync`). A worker token with an explicit machine:<id> scope = machine;
      // every other worker token (explicit wolf:<name>@<machine>, or a legacy host token) = wolf until F18. A repeated ?types= uses the first value.
      const filter = parseBody(EventsQuerySchema, Object.fromEntries(["types", "workspace"].filter((k) => url.searchParams.has(k)).map((k) => [k, url.searchParams.get(k)!])));
      const scope: EventScope | null = !identity ? { kind: "owner" } : identity.kind === "worker" ? { kind: identity.explicitScope && identity.scope.kind === "machine" ? "machine" : "wolf" } : identity.kind === "console" || identity.kind === "browser" ? { kind: "device" } : null;
      ctx.bus.attach(res, cursor, wantsActivity ? { pack: ctx.packOf(identity!), bus: ctx.activityBus } : undefined, { filter, scope });
      if (tokenId) {
        // Revoked between auth and attach, or later (the watcher): close this stream.
        if (!ctx.tokens.ids().includes(tokenId)) return void res.destroy();
        let set = ctx.streams.get(tokenId);
        if (!set) ctx.streams.set(tokenId, (set = new Set()));
        set.add(res);
        res.once("close", () => set!.delete(res));
      }
      return;
};

export function createHubEventsRoutes(): Record<Name, Handler> {
  return {
    hubEvents: h0,
  };
}
