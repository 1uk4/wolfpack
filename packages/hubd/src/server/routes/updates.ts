import { RELEASE_REPO } from "@wolfpack/client/runtime";
import { parseBody, send } from "../http.js";
import { buildUpdatesView, normalizeVersion } from "../../services/updates/update-view.js";
import { UpdateNotesQuerySchema } from "@wolfpack/protocol";
import type { Handler } from "../router.js";

export const UPDATES_ROUTE_NAMES = ["hubUpdates", "hubUpdateNotes"] as const;
type Name = (typeof UPDATES_ROUTE_NAMES)[number];

export function createHubUpdatesRoutes(): Record<Name, Handler> {
  return {
    hubUpdates: async (ctx, { res }) => {
      const { updateManifests, machinePresence, health, link, registry } = ctx;
      // Async and cached: the manifest fetch has a timeout and a TTL, and the presence snapshot is in memory. A failed fetch only sets manifestError.
      const presence = machinePresence.snapshot(health!.self());
      const channels = new Set<"stable" | "main">(["stable"]);
      if (presence.hub.entry.channel === "main") channels.add("main");
      for (const m of presence.machines) if (m.entries.some((e) => e.kind === "workerd" && e.channel === "main")) channels.add("main");
      const manifests: Partial<Record<"stable" | "main", Awaited<ReturnType<typeof updateManifests.stable>>>> = {};
      await Promise.all(
        [...channels].map(async (c) => {
          manifests[c] = await updateManifests[c]();
        }),
      );
      const pack = await registry.readPack().catch(() => undefined);
      const isHubHost = pack && ((h: string) => pack.machines[h]?.roles.includes("hub") === true);
      return send(res, 200, buildUpdatesView({ presence, manifests, commands: (h) => link.commands(h), isHubHost }));
    },
    hubUpdateNotes: async (ctx, { res, url }) => {
      const { updateManifests, releaseNotes, machinePresence, health } = ctx;
      const q = parseBody(UpdateNotesQuerySchema, Object.fromEntries(url.searchParams));
      const tag = `${q.component}/v${q.version}`;
      const link = q.version.includes("-") ? {} : { url: `https://github.com/${RELEASE_REPO}/releases/tag/${tag}` };
      // Only versions the hub knows (running or newest in a manifest) reach GitHub; anything else is answered without a call.
      const presence = machinePresence.snapshot(health!.self());
      const known = new Set<string>();
      if (q.component === "hubd" && presence.hub.entry.version) known.add(presence.hub.entry.version);
      for (const m of presence.machines)
        if (q.component === "workerd") {
          for (const v of [m.versions.workerd, ...m.entries.map((e) => e.updateState?.latest)]) {
            const n = normalizeVersion(v);
            if (n) known.add(n);
          }
        }
      for (const fetcher of Object.values(updateManifests)) {
        const { manifest } = await fetcher();
        const e = manifest?.components[q.component];
        if (e) known.add(e.version);
        if (q.component === "workerd" && manifest?.bundle) known.add(manifest.bundle.version);
      }
      const notes = known.has(q.version) ? await releaseNotes.get(tag) : null;
      return send(res, 200, {
        component: q.component,
        version: q.version,
        ...(notes === "none" ? { status: "none" } : notes ? { status: "ok", ...notes } : { status: "unavailable", ...link }),
      });
    },
  };
}
