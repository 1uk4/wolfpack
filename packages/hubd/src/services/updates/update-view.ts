// GET /v1/updates: the hub and each machine with what they run and the newer release, from the presence store and the release manifests.
// Pure: the caller does the (async, cached) manifest fetch. A dev build or an unknown version is never reported as behind.
import { type PresenceResponse, type UpdatesViewOut } from "@wolfpack/protocol";
import { compareVersions, isDevVersion, type ManifestResult } from "@wolfpack/client/runtime";

type Channel = "stable" | "main";
type Row = UpdatesViewOut["components"][number];

export interface UpdateViewInput {
  presence: PresenceResponse;
  /** The manifest of each channel; a channel nobody runs may be absent. */
  manifests: Partial<Record<Channel, ManifestResult>>;
  /** The command kinds a machine advertised in its hello. */
  commands: (hostId: string) => readonly string[];
}

export function buildUpdatesView({ presence, manifests, commands }: UpdateViewInput): UpdatesViewOut {
  const behind = (component: string, channel: Channel, current: string | null): { available: string | null; notesUrl: string | null } => {
    const entry = manifests[channel]?.manifest?.components[component];
    if (!entry) return { available: null, notesUrl: null };
    const cmp = current && !isDevVersion(current) ? compareVersions(current, entry.version) : null;
    return cmp !== null && cmp < 0 ? { available: entry.version, notesUrl: entry.notesUrl } : { available: null, notesUrl: null };
  };
  const hubEntry = presence.hub.entry;
  const hubChannel: Channel = hubEntry.channel ?? "stable";
  const hubCurrent = hubEntry.version ?? null;
  const rows: Row[] = [
    {
      name: "hubd",
      machine: null,
      channel: hubChannel,
      current: hubCurrent,
      ...behind("hubd", hubChannel, hubCurrent),
      state: null,
      online: true,
      commands: [],
    },
  ];
  for (const m of presence.machines) {
    const entry = m.entries.find((e) => e.kind === "workerd");
    const channel: Channel = entry?.channel ?? "stable";
    const current = m.versions.workerd ?? entry?.version ?? null;
    rows.push({
      name: "workerd",
      machine: m.id,
      channel,
      current,
      ...behind("workerd", channel, current),
      state: entry?.updateState?.state ?? null,
      online: m.link === "online",
      commands: [...commands(m.id)],
    });
  }
  const used = [...new Set(rows.map((r) => r.channel))].map((c) => manifests[c]).filter((r): r is ManifestResult => r !== undefined);
  const times = used.flatMap((r) => (r.fetchedAt ? [r.fetchedAt] : [])).sort();
  const error = used.find((r) => r.error && !r.manifest)?.error;
  return {
    channel: hubChannel,
    checkedAt: times.length ? times[times.length - 1]! : null,
    outdated: rows.some((r) => r.available !== null),
    ...(error ? { manifestError: error } : {}),
    components: rows,
  };
}
