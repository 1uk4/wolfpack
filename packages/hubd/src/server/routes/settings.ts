import { callerIsOwner } from "../gates.js";
import { HubError } from "../errors.js";
import { parseBody, send } from "../http.js";
import { modelCatalog, modelQueryAllowed } from "../../adapters/model-catalog.js";
import { ModelCatalogQuerySchema, NeedsYouQuerySchema } from "@wolfpack/protocol";
import { DEFAULT_CURATOR_POLL_MS } from "../../services/curator/curator.js";
import { ollamaFromEnv } from "@wolfpack/kb-read/kb-match";
import { buildHubSettings } from "../../services/settings/settings.js";
import type { Handler } from "../router.js";

export const SETTINGS_ROUTE_NAMES = ["hubModels", "hubNeedsYou", "hubGetPref", "hubPutPref", "hubSttToken", "hubSettings"] as const;
type Name = (typeof SETTINGS_ROUTE_NAMES)[number];

export function createHubSettingsRoutes(): Record<Name, Handler> {
  return {
    hubModels: async (ctx, { res, url, identity }) => {
      const { machinePresence, health, registry } = ctx;
      const q = parseBody(ModelCatalogQuerySchema, Object.fromEntries(url.searchParams));
      const machines = machinePresence.snapshot(health!.self()).machines;
      const sc = identity?.scope;
      if ((q.wolf || q.machine) && identity && (sc!.kind === "wolf" || sc!.kind === "machine")) {
        // Machine-scoped answers reveal key presence and transport: a wolf or machine may ask only about its own host. Owner and device tokens (the console's path) are owner-equivalent.
        const placed = (n: string) => (registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === n && w.host === identity.hostId);
        if (!modelQueryAllowed(q, machines, { hostId: identity.hostId, wolf: sc!.kind === "wolf" ? sc!.wolf : undefined, placed }))
          throw new HubError("forbidden", "machine-scoped model reachability is for the owner, or a wolf or machine asking about itself");
      }
      return send(res, 200, modelCatalog(q, machines));
    },
    hubNeedsYou: async (ctx, { res, url, identity }) => {
      const { needsYou, readableDomains, registry } = ctx;
      // The owner (an owner or device token) sees everything; a wolf or machine token only its own wolves' cards and the workspaces it can read.
      const q = parseBody(NeedsYouQuerySchema, Object.fromEntries(url.searchParams));
      const kind = identity?.scope.kind;
      const all = !identity || kind === "owner" || kind === "device";
      const readable = identity ? readableDomains(identity) : undefined;
      const ownerDevice = !!identity?.tokenId && callerIsOwner(ctx.tokens.list(), identity.tokenId);
      const hideMessageText = !!identity && identity.kind !== "worker" && !ownerDevice;
      const caller = all
        ? { all: true, hideMessageText }
        : {
            all: false,
            wolf: (n: string) =>
              identity!.scope.kind === "wolf"
                ? identity!.scope.wolf === n
                : (registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === n && w.host === identity!.hostId),
            domain: (d: string) => readable?.has(d) === true,
          };
      return send(res, 200, await needsYou.read(caller, q));
    },
    hubGetPref: async (ctx, { res, params, identity }) => {
      const { prefs } = ctx;
      const { deviceCaller } = ctx.gates;
      const who = deviceCaller(identity);
      return send(res, 200, { value: await prefs.get(who.owner, params.key ?? "") });
    },
    hubPutPref: async (ctx, { req, res, params, identity }) => {
      const { prefs, readBody } = ctx;
      const { deviceCaller } = ctx.gates;
      const who = deviceCaller(identity);
      const body = await readBody(req);
      if (body === null || typeof body !== "object" || !("value" in body)) throw new HubError("invalid_request", "body must be {value}");
      const value = (body as { value: unknown }).value;
      await prefs.put(who.owner, params.key ?? "", value);
      return send(res, 200, { value });
    },
    hubSttToken: async (ctx, { res, identity }) => {
      const { stt } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      return send(res, 200, await stt.mint());
    },
    hubSettings: async (ctx, { res, identity }) => {
      const { opts, inboxRoot, receiptsRoot, host, port, consoleUrl } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity); // console / browser tokens only
      return send(
        res,
        200,
        buildHubSettings({
          dataDir: opts.dataDir,
          host,
          port: opts.socketPath === undefined ? port : undefined,
          socketPath: opts.socketPath,
          socketMode: opts.socketMode,
          consoleUrl,
          inboxRoot,
          receiptsRoot,
          kbPollMs: opts.kbPollMs,
          kbSettleMs: opts.kbSettleMs,
          receiptPollMs: opts.receiptPollMs,
          eventBufferSize: opts.eventBufferSize,
          maxEventStreams: opts.maxEventStreams,
          linkContributionMaxBytes: opts.linkContributionMaxBytes,
          curator: { enabled: true, pollMs: DEFAULT_CURATOR_POLL_MS, ...opts.curator },
          ollama: opts.ollama ?? ollamaFromEnv(),
        }),
      );
    },
  };
}
