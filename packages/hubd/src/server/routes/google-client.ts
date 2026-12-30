import { PutGoogleClientBodySchema } from "@wolfpack/protocol";
import type { GoogleClientStore } from "../../services/connections/google-client-store.js";
import { HubError } from "../errors.js";
import { send } from "../http.js";
import type { Handler } from "../router.js";

export const GOOGLE_CLIENT_ROUTE_NAMES = ["hubGetGoogleClient", "hubPutGoogleClient", "hubDeleteGoogleClient"] as const;
type Name = (typeof GOOGLE_CLIENT_ROUTE_NAMES)[number];

export const createHubGoogleClientRoutes = (store: GoogleClientStore): Record<Name, Handler> => ({
  hubGetGoogleClient: (ctx, a) => {
    ctx.gates.ownerCaller(a.identity);
    send(a.res, 200, store.status());
  },
  hubPutGoogleClient: async (ctx, a) => {
    ctx.gates.ownerCaller(a.identity);
    const body = PutGoogleClientBodySchema.safeParse(await ctx.readBody(a.req));
    ctx.gates.ownerCaller(a.identity);
    if (!body.success) throw new HubError("invalid_request", "send only a Google Client ID and Client Secret, each on one line, as Google shows them");
    store.save(body.data);
    send(a.res, 200, store.status());
  },
  hubDeleteGoogleClient: (ctx, a) => {
    ctx.gates.ownerCaller(a.identity);
    store.remove();
    send(a.res, 200, store.status());
  },
});
