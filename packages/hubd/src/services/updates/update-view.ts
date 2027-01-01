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
  isHubHost?: (hostId: string) => boolean;
}

/** Old workerds report the bundle's VERSION tag ("console/v0.2.0-main.4"): strip a "<component>/" prefix and a leading v. */
export function normalizeVersion(v: string | null | undefined): string | null {
  const t = v
    ?.trim()
    .replace(/^(?:cli|workerd|wolfd|hubd|console)\//, "")
    .replace(/^v(?=\d)/, "");
  return t ? t : null;
}

export function buildUpdatesView({ presence, manifests, commands, isHubHost = () => true }: UpdateViewInput): UpdatesViewOut {
  const behind = (component: string, channel: Channel, current: string | null): { available: string | null; notesUrl: string | null } => {
    const entry = manifests[channel]?.manifest?.components[component];
    if (!entry) return { available: null, notesUrl: null };
    const cmp = current && !isDevVersion(current) ? compareVersions(current, entry.version) : null;
    return cmp !== null && cmp < 0 ? { available: entry.version, notesUrl: entry.notesUrl } : { available: null, notesUrl: null };
  };
  // A bundle machine's workerd `current` is the bundle version, so it is compared with the channel's top-level `bundle.version` (schema 2), never with
  // the workerd component. A machine is a bundle machine when it reports a versions.json (`components`) or a pack updateState. Its own updateState.latest,
  // when newer than current, also counts (a root host's check or a user-install updater can be ahead of the hub's manifest cache).
  const newer = (current: string | null, v: string | null | undefined): string | null => {
    const n = normalizeVersion(v);
    const cmp = current && n && !isDevVersion(current) ? compareVersions(current, n) : null;
    return n && cmp !== null && cmp < 0 ? n : null;
  };
  const bundleBehind = (channel: Channel, current: string | null, own: string | null | undefined): { available: string | null; notesUrl: string | null } => {
    const fromManifest = newer(current, manifests[channel]?.manifest?.bundle?.version);
    const fromMachine = newer(current, own);
    const available = [fromManifest, fromMachine].filter((v): v is string => v !== null).sort((a, b) => compareVersions(b, a) ?? 0)[0] ?? null;
    return { available, notesUrl: null };
  };
  const hubEntry = presence.hub.entry;
  const hubChannel: Channel = hubEntry.channel ?? "stable";
  const hubCurrent = normalizeVersion(hubEntry.version);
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
  // One row per component per machine: workerd, each wolfd (`wolfd/<wolf>`), and cli/hubd/console/... from the bundle's versions.json or a console entry.
  for (const m of presence.machines) {
    const entry = m.entries.find((e) => e.kind === "workerd");
    const channel: Channel = entry?.channel ?? "stable";
    const online = m.link === "online";
    const found: Array<{ name: string; base: string; current: string | null; channel?: Channel }> = [
      { name: "workerd", base: "workerd", current: normalizeVersion(m.versions.workerd ?? entry?.version) },
    ];
    const wolfds = m.entries.filter((e) => e.kind === "wolfd");
    for (const w of wolfds) found.push({ name: `wolfd/${w.id}`, base: "wolfd", current: normalizeVersion(w.version), channel: w.channel ?? undefined });
    const consoleEntry = m.entries.find((e) => e.kind === "console");
    for (const [name, v] of Object.entries(entry?.components ?? {})) {
      if (name === "workerd" || (name === "wolfd" && wolfds.length) || (name === "console" && consoleEntry?.version)) continue;
      if (!isHubHost(m.id) && ["cli", "hubd", "console"].includes(name)) continue;
      found.push({ name, base: name, current: normalizeVersion(v) });
    }
    if (consoleEntry) found.push({ name: "console", base: "console", current: normalizeVersion(consoleEntry.version) });
    const isBundle = !!entry && (!!entry.components || entry.updateState?.target === "pack");
    for (const f of found) {
      const bundleRow = f.name === "workerd" && isBundle;
      rows.push({
        name: f.name,
        machine: m.id,
        channel: f.channel ?? channel,
        current: f.current,
        ...(bundleRow ? bundleBehind(channel, f.current, entry?.updateState?.latest) : behind(f.base, f.channel ?? channel, f.current)),
        state: f.name === "workerd" ? (entry?.updateState?.state ?? null) : null,
        online,
        commands: f.name === "workerd" ? [...commands(m.id)] : [],
      });
    }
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
