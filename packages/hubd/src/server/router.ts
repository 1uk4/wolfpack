import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthIdentity } from "../services/auth/auth.js";
import type { HubRouteMatch } from "./route-names.js";
import type { Actor } from "@wolfpack/protocol";
import type { HubCtx } from "./context.js";
import { HubError } from "./errors.js";

/** What `dispatch` has resolved by the time it picks a handler: the matched route, its params and the verified caller. */
export interface RouteArgs {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  identity: AuthIdentity | undefined;
  tokenId: string | undefined;
  /** The matched route (`name` is the table key; the rest is the v1 route entry). */
  m: HubRouteMatch;
  actor: Actor;
}

export type Handler<C = HubCtx> = (ctx: C, args: RouteArgs) => Promise<void> | void;

export interface Router<C = HubCtx> {
  /** Add handlers by route name; a name registered twice (or in two calls) throws. */
  register(routes: Record<string, Handler<C>>): void;
  /** The handler for every name nobody registered. */
  fallback(handler: Handler<C>): void;
  /** One Map lookup, then the fallback. */
  handle(name: string, ctx: C, args: RouteArgs): Promise<void>;
}

export function createRouter<C = HubCtx>(): Router<C> {
  const routes = new Map<string, Handler<C>>();
  let fallback: Handler<C> | undefined;
  return {
    register(table) {
      for (const [name, h] of Object.entries(table)) {
        if (routes.has(name)) throw new Error(`route ${name} is registered twice`);
        routes.set(name, h);
      }
    },
    fallback(h) {
      fallback = h;
    },
    async handle(name, ctx, args) {
      const h = routes.get(name) ?? fallback;
      if (!h) throw new HubError("not_found", `no handler for ${name}`);
      await h(ctx, args);
    },
  };
}
