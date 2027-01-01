// Pack's service (decision 0105): machines, wolves, health, paired devices and a machine's key names, over the SDK's `/v1` client, and the writes of
// the Pack page. Nothing here reads the route or the runtime. The machines, wolves and health lists are kept on the device for offline reading; the
// devices list and the key names never are (tokens and secrets are not worth keeping). A key's value is never held here: the view seals it and the
// service only sends what the view hands over.
import { resetWatchState, watchState } from "./watch-state";
import { V1ClientError, isHubUnreachable } from "@wolfpack/client/browser";
import { setTypeSupported, typeSupported } from "../../shared/events/capabilities";
import { markPendingUpdate } from "./pending-update";
import type { ActivityHistoryQuery, ActivityHistoryRowWire, SendKey } from "@wolfpack/protocol";
import type { QueryKey } from "@tanstack/react-query";
import { keys as frameKeys, type WorkspaceRow, queries as frameQueries, mutations as frameMutations } from "../../shared/query/frame-service";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import { ranCommand, ranUpdate } from "../../shared/app/command-result";
import type { Api, UpdatesView } from "../../shared/sdk";
import { keyMachineOf, type CommandResult, type KeyMachine } from "./model/keys";
import { machineRows, wolfRows, type DeviceRow, type HealthView, type MachinesData, type WolvesData } from "./model";
import { packLoad, type LoadMachine } from "./model/pack-load";

/** The key names a machine has and whether each is set (never the values). */
export type MachineKeyList = { keys: { name: string; set: boolean }[]; machineKey?: { publicKey: string; fingerprint: string; changed: boolean } };
type Command = Parameters<Api["machines"]["command"]>[0]["body"];

export const keys = {
  all: ["pack"] as const,
  machines: (): QueryKey => ["pack", "machines"],
  wolves: (): QueryKey => ["pack", "wolves"],
  health: (): QueryKey => ["pack", "health"],
  load: (): QueryKey => ["pack", "load"],
  kills: (): QueryKey => ["pack", "kills"],
  devices: (): QueryKey => ["pack", "devices"],
  workspaces: frameKeys.workspaces,
  updates: (): QueryKey => ["pack", "updates"],
  machineKeys: (machine: string): QueryKey => ["pack", "keys", machine],
  subscription: (machine: string): QueryKey => ["pack", "subscription", machine],
  instructions: (workspace: string): QueryKey => ["pack", "instructions", workspace],
  docRevisions: (workspace: string, name: string): QueryKey => ["pack", "instructions", workspace, "revisions", name],
};

type Wsp = Api["workspaces"];
export type InstructionsManifest = Awaited<ReturnType<Wsp["instructionsList"]>>;
export type DocRevisions = Awaited<ReturnType<Wsp["instructionsRevisions"]>>;
/** The manifest (with text) and the effective source of a workspace's instructions. */
export interface InstructionsData {
  manifest: InstructionsManifest;
  source: "hub" | "repo" | null;
}

export const queries = {
  /** Instructions and standards of one workspace, with text, and its `instructionsSource` (hub or repo). */
  instructions: (api: Api, workspace: string): QueryDef<InstructionsData> => ({
    queryKey: keys.instructions(workspace),
    queryFn: async ({ signal }) => {
      const [manifest, ws] = await Promise.all([
        api.workspaces.instructionsList({ path: { id: workspace }, query: { text: "1" } }, { signal }),
        api.workspaces.get({ path: { id: workspace } }, { signal }),
      ]);
      return { manifest, source: ws.instructionsSource ?? null };
    },
  }),
  /** Past revisions of one document (the hub keeps the last 20). */
  docRevisions: (api: Api, workspace: string, name: string): QueryDef<DocRevisions> => ({
    queryKey: keys.docRevisions(workspace, name),
    queryFn: ({ signal }) => api.workspaces.instructionsRevisions({ path: { id: workspace, name } }, { signal }),
  }),
  /** The hub's updates view: what each machine runs, the newer release and the host updater stage. Reading it again makes the hub re-read the release manifest. */
  updates: (api: Api): QueryDef<UpdatesView> => ({ queryKey: keys.updates(), queryFn: ({ signal }) => api.updates.get(undefined, { signal }) }),
  /** Machines with their live link, and presence for the workerd version (presence is secondary: a hub without it still lists machines). */
  machines: (api: Api): QueryDef<MachinesData> => ({
    queryKey: keys.machines(),
    queryFn: async ({ signal }) => {
      const [machines, presence] = await Promise.all([
        api.machines.list(undefined, { signal }),
        api.presence.get(undefined, { signal }).catch((e: unknown) => {
          if (signal.aborted) throw e;
          return null;
        }),
      ]);
      return { machines: machineRows(machines.machines, presence) };
    },
    meta: { persist: true },
  }),
  /** The sidebar machine list: every machine's load and its wolves' memory and 24 h tokens, from presence (workerd reports every 30 s). */
  load: (api: Api): QueryDef<LoadMachine[]> => ({
    queryKey: keys.load(),
    queryFn: async ({ signal }) => packLoad(await api.presence.get(undefined, { signal })),
  }),
  /** Wolves, with the pack etag (from the machine list) that retire sends as If-Match. */
  wolves: (api: Api): QueryDef<WolvesData> => ({
    queryKey: keys.wolves(),
    queryFn: async ({ signal }) => {
      const [wolves, machines] = await Promise.all([api.wolves.list(undefined, { signal }), api.machines.list(undefined, { signal })]);
      return { etag: machines.etag, wolves: wolfRows(wolves.items) };
    },
    meta: { persist: true },
  }),
  /** The watchdog's recent kill records (the activity history, verb runaway-killed, last 24 h). */
  kills: (api: Api): QueryDef<ActivityHistoryRowWire[]> => ({
    queryKey: keys.kills(),
    queryFn: async ({ signal }) => {
      const query: ActivityHistoryQuery = { verb: "runaway-killed", since: Date.now() - 24 * 3600_000, limit: 50 };
      // The SDK types the history answer loosely; the wire shape is `{ items, next }` (see activity/service.ts).
      return ((await api.activity.history({ query }, { signal })) as unknown as { items: ActivityHistoryRowWire[] }).items;
    },
  }),
  health: (api: Api): QueryDef<HealthView> => ({
    queryKey: keys.health(),
    queryFn: ({ signal }) => api.pack.health(undefined, { signal }),
    meta: { persist: true },
  }),
  /** Paired devices (the hub decides what a caller sees). Never kept on the device. */
  devices: (api: Api): QueryDef<DeviceRow[]> => ({
    queryKey: keys.devices(),
    queryFn: async ({ signal }) => {
      const page = await api.identity.listTokens(undefined, { signal });
      return page.items.map((d) => ({ id: d.id, label: d.label, kind: d.kind, self: d.self, lastUsedAt: d.lastUsedAt ?? null }));
    },
  }),
  /** The key names of one machine and whether each is set. Never kept on the device. */
  machineKeys: (api: Api, machine: string): QueryDef<MachineKeyList> => ({
    queryKey: keys.machineKeys(machine),
    queryFn: async ({ signal }) => {
      const r = await api.machines.keys({ path: { id: machine } }, { signal });
      return { keys: r.keys, ...(r.machineKey ? { machineKey: r.machineKey } : {}) };
    },
  }),
};

export const mutations = {
  /** Read one document now (the text the hub holds), for the "changed elsewhere" view after a 409. Nothing to refresh. */
  readDoc: (api: Api): MutationDef<{ workspace: string; name: string }, { revision: number; text: string; updatedBy: string }> => ({
    mutationFn: (v) => api.workspaces.instructionsGet({ path: { id: v.workspace, name: v.name } }),
  }),
  /** Save a document on the revision it was read at; a stale base is a 409 the view turns into "changed elsewhere". */
  putDoc: (api: Api): MutationDef<{ workspace: string; name: string; text: string; basedOnRevision: number }, { revision: number }> => ({
    mutationFn: (v) => api.workspaces.instructionsPut({ path: { id: v.workspace, name: v.name }, body: { text: v.text, basedOnRevision: v.basedOnRevision } }),
    invalidate: (v) => [keys.instructions(v.workspace)],
  }),
  deleteDoc: (api: Api): MutationDef<{ workspace: string; name: string; basedOnRevision: number }, { revision: number }> => ({
    mutationFn: (v) => api.workspaces.instructionsDelete({ path: { id: v.workspace, name: v.name }, query: { basedOnRevision: v.basedOnRevision } }),
    invalidate: (v) => [keys.instructions(v.workspace)],
    invalidateOnError: (v, e) => (e.code === "conflict" ? [keys.instructions(v.workspace)] : []),
  }),
  setInstructionsSource: (api: Api): MutationDef<{ workspace: string; source: "hub" | "repo" }, unknown> => ({
    mutationFn: (v) => api.workspaces.update({ path: { id: v.workspace }, body: { settings: { instructionsSource: v.source } } }),
    invalidate: (v) => [keys.instructions(v.workspace)],
  }),
  createWorkspace: (api: Api): MutationDef<{ name: string; label?: string; description?: string }, unknown> => ({
    mutationFn: (v) => api.workspaces.create({ body: v }),
    invalidate: () => [keys.workspaces()],
  }),
  updateWorkspace: (api: Api): MutationDef<{ id: string; label?: string; description?: string }, unknown> => ({
    mutationFn: (v) =>
      api.workspaces.update({
        path: { id: v.id },
        body: { settings: { ...(v.label !== undefined ? { label: v.label } : {}), ...(v.description !== undefined ? { description: v.description } : {}) } },
      }),
    invalidate: () => [keys.workspaces()],
  }),
  /** 409 while a wolf subscribes: the hub's message reaches the owner as it is. */
  deleteWorkspace: (api: Api): MutationDef<{ id: string }, unknown> => ({
    mutationFn: (v) => api.workspaces.delete({ path: { id: v.id } }),
    invalidate: () => [keys.workspaces()],
  }),
  /** Restart workerd on a machine. A machine that did not run the command throws in plain words (`ranCommand`). */
  restartMachine: (api: Api): MutationDef<{ machine: string }, unknown> => ({
    mutationFn: (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: { kind: "workerd.restart" } })),
    invalidate: () => [keys.machines(), keys.health(), keys.updates()],
  }),
  /** Starts an update of one component (`update.run`) on a machine. The hub's answer for a machine that did not run it throws in plain words. */
  runUpdate: (api: Api): MutationDef<{ machine: string; component?: string }, unknown> => ({
    mutationFn: async (v) => {
      const r = await ranUpdate(
        api.machines.command({ path: { id: v.machine }, body: { kind: "update.run", args: v.component ? { component: v.component } : {} } as Command }),
      );
      markPendingUpdate(v.machine);
      return r;
    },
    invalidate: () => [keys.machines(), keys.health(), keys.updates()],
  }),
  /** Retry a failed update: `update.run` with `clearFailed`, which clears the held failure on the machine and tries again. */
  retryUpdate: (api: Api): MutationDef<{ machine: string; component?: string }, unknown> => ({
    mutationFn: async (v) => {
      const r = await ranUpdate(
        api.machines.command({
          path: { id: v.machine },
          body: { kind: "update.run", args: { ...(v.component ? { component: v.component } : {}), clearFailed: true } } as Command,
        }),
      );
      markPendingUpdate(v.machine);
      return r;
    },
    invalidate: () => [keys.machines(), keys.health(), keys.updates()],
  }),
  restartWolf: (api: Api): MutationDef<{ name: string }, unknown> => ({
    mutationFn: (v) => api.wolves.restart({ path: { name: v.name } }),
    invalidate: () => [keys.wolves(), keys.health()],
  }),
  /** Retire a wolf; `etag` is the pack etag the list loaded. A retire changes the pack revision, so the machines are read again too. */
  retireWolf: (api: Api): MutationDef<{ name: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.retire({ path: { name: v.name } }, { ifMatch: v.etag }),
    invalidate: () => [keys.wolves(), keys.machines(), keys.health()],
    invalidateOnError: (_v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [keys.wolves(), keys.machines()] : []),
  }),
  mintPairingCode: (api: Api): MutationDef<Record<string, never>, { code: string; expiresAt: string }> => ({
    mutationFn: () => api.identity.mintPairingCode({ body: {} }),
  }),
  /** Adds a machine to the pack (If-Match from a fresh read), then mints its machine-scoped pairing code, as the CLI's `machine add` does. A failed mint leaves the machine in the pack (pending until it pairs). */
  addMachine: (api: Api): MutationDef<{ name: string }, { code: string; expiresAt: string }> => ({
    mutationFn: async (v) => {
      const cur = await api.machines.list();
      // A retry after a failed mint finds the machine already in the pack: skip the create and just mint.
      if (!cur.machines.some((m) => m.name === v.name)) {
        try {
          await api.machines.create({ body: { name: v.name } }, { ifMatch: cur.etag });
        } catch (e) {
          if ((e as { code?: unknown }).code !== "conflict") throw e;
        }
      }
      return api.identity.mintPairingCode({ body: { label: v.name, scope: `machine:${v.name}` } });
    },
    invalidate: () => [keys.machines(), keys.health()],
    invalidateOnError: () => [keys.machines()],
  }),
  /** New wolf: read the pack etag fresh, then POST /v1/wolves with it; the target machine's workerd starts the wolf. */
  createWolf: (api: Api): MutationDef<{ name: string; machine: string; domain: string; model: string }, unknown> => ({
    mutationFn: async (v) => {
      const cur = await api.pack.get();
      return api.wolves.create({ body: { name: v.name.trim(), machine: v.machine, domain: v.domain, model: v.model } }, { ifMatch: cur.etag });
    },
    invalidate: () => [keys.wolves(), keys.machines(), keys.health()],
  }),
  revokeDevice: (api: Api): MutationDef<{ id: string }, unknown> => ({
    mutationFn: (v) => api.identity.revokeToken({ path: { id: v.id } }),
    invalidate: () => [keys.devices()],
  }),
  /** Sends a key to a machine. `build` makes the sealed command at send time, so the key is never held in a hook or a cache; a failure of the seal is a failure like any other. */
  sendKey: (api: Api): MutationDef<{ machine: string; build: () => Promise<Command> }, unknown> => ({
    mutationFn: async (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: await v.build() })),
    invalidate: (v) => [keys.machineKeys(v.machine)],
  }),
  acknowledgeKey: (api: Api): MutationDef<{ machine: string; fingerprint: string }, unknown> => ({
    mutationFn: (v) => api.machines.ackKey({ path: { id: v.machine }, body: { fingerprint: v.fingerprint } }),
    invalidate: (v) => [keys.machineKeys(v.machine)],
  }),
};

/** `pack.machines` (the hub emits it when a machine, a wolf or the pack changes) reads the three lists again. Devices and key names change only by the owner's own writes. */
export const events: ServiceEvents = {
  topics: {
    "pack.machines": { keys: () => [keys.machines(), keys.wolves(), keys.health(), keys.load()] },
    // Any instructions change (or a resync) re-reads the manifests and revision lists that are open; closed ones are not loaded, so this is cheap.
    "workspace.instructions": { keys: () => [["pack", "instructions"]] },
  },
};
export const packEvents = events;

// --- Keys section

export const keyGridKey = (): QueryKey => ["pack", "key-grid"];

export const keyQueries = {
  /** Every machine with its key names. A machine whose keys cannot be read is listed as one that cannot take keys. Never kept on the device. */
  keyMachines: (api: Api): QueryDef<KeyMachine[]> => ({
    queryKey: keyGridKey(),
    queryFn: async ({ signal }) => {
      const [list, presence] = await Promise.all([
        api.machines.list(undefined, { signal }),
        api.presence.get(undefined, { signal }).catch((e: unknown) => {
          if (signal.aborted) throw e;
          return null;
        }),
      ]);
      return Promise.all(
        list.machines.map(async (m) => {
          const answer = await api.machines.keys({ path: { id: m.name } }, { signal }).catch((e: unknown) => {
            if (signal.aborted) throw e;
            return null;
          });
          return keyMachineOf({ id: m.name, link: m.link, roles: m.roles }, answer, presence);
        }),
      );
    },
  }),
};

export type LocalKeys = Awaited<ReturnType<Api["localKeys"]["list"]>>["keys"];
export type LocalSetResult = Awaited<ReturnType<Api["localKeys"]["set"]>>;
export const localKeysKey = (): QueryKey => ["pack", "local-keys"];

export const localKeyQueries = {
  /** The key slots of a pack started by `wolfpack up` (no hub). `null`: this is not a local pack (the route is absent, 404) or nothing answered. */
  localKeys: (api: Api): QueryDef<LocalKeys | null> => ({
    queryKey: localKeysKey(),
    queryFn: async () => {
      try {
        return (await api.localKeys.list()).keys;
      } catch (e) {
        // A gateway error or timeout from the proxy is a failed refresh, not "this is a hub": throw so the query keeps its last answer, or a tick
        // would be sent to the hub route and fail as "Not saved".
        if (e instanceof V1ClientError && isHubUnreachable(e)) throw e;
        return null;
      }
    },
  }),
};

export const localKeyMutations = {
  setLocalKey: (api: Api): MutationDef<{ slot: string; key: string }, LocalSetResult> => ({
    mutationFn: (v) => api.localKeys.set({ path: { slot: v.slot }, body: { key: v.key } }),
    invalidate: (_v, r) => (r.ok ? [localKeysKey()] : []),
  }),
  removeLocalKey: (api: Api): MutationDef<{ slot: string }, unknown> => ({
    mutationFn: (v) => api.localKeys.remove({ path: { slot: v.slot } }),
    invalidate: () => [localKeysKey()],
  }),
};

export const keyMutations = {
  /** `set`: `build` makes the sealed key.set command; `remove`: key.remove for the slot. */
  sendKeyCommand: (api: Api): MutationDef<{ machine: string; build: () => Promise<Command> }, CommandResult> => ({
    mutationFn: async (v) => (await api.machines.command({ path: { id: v.machine }, body: await v.build() })) as CommandResult,
    invalidate: (_v, r) => (r.ok ? [keyGridKey()] : []),
  }),
  ackKeyChange: (api: Api): MutationDef<{ machine: string; fingerprint: string }, unknown> => ({
    mutationFn: (v) => api.machines.ackKey({ path: { id: v.machine }, body: { fingerprint: v.fingerprint } }),
    invalidate: () => [keyGridKey()],
  }),
};

// --- Machine cards

/** A machine's update subscription (work-wolfpack-j5cXJoQ): the channel and mode its updater reads. `managed: false`: the machine has no updater. */
export type SubscriptionView =
  | { managed: false }
  | {
      managed: true;
      channel: "stable" | "main";
      mode: "off" | "button" | "auto";
      /** Absent: an older worker on that machine that does not know per-component modes. */ components?: Record<string, "off" | "button" | "auto">;
      exists: boolean;
    };
type SubscriptionData = {
  channel: "stable" | "main";
  mode: "off" | "button" | "auto";
  components?: Record<string, "off" | "button" | "auto">;
  exists?: boolean;
};

export const machineQueries = {
  /** Read over the command channel (subscription.get); never kept on the device: it is the machine's own file. */
  subscription: (api: Api, machine: string): QueryDef<SubscriptionView> => ({
    queryKey: keys.subscription(machine),
    queryFn: async () => {
      const r = (await api.machines.command({ path: { id: machine }, body: { kind: "subscription.get", args: {} } as Command })) as CommandResult & {
        data?: SubscriptionData;
      };
      if (!r.ok && r.code === "not_managed") return { managed: false };
      const d = (await ranCommand(Promise.resolve(r))) as CommandResult & { data?: SubscriptionData };
      return {
        managed: true,
        channel: d.data?.channel === "main" ? "main" : "stable",
        mode: d.data?.mode ?? "button",
        components: d.data?.components,
        exists: d.data?.exists !== false,
      };
    },
  }),
};

export const machineMutations = {
  /** Saves channel and mode together (subscription.set): the machine writes the file its updater reads. Answers what was saved. */
  setSubscription: (
    api: Api,
  ): MutationDef<
    { machine: string; channel: "stable" | "main"; mode: "off" | "button" | "auto"; components?: Record<string, "off" | "button" | "auto"> },
    SubscriptionData
  > => ({
    mutationFn: async (v) => {
      const r = (await ranCommand(
        api.machines.command({
          path: { id: v.machine },
          body: {
            kind: "subscription.set",
            args: { channel: v.channel, mode: v.mode, ...(v.components && Object.keys(v.components).length ? { components: v.components } : {}) },
          } as Command,
        }),
      )) as CommandResult & { data?: SubscriptionData };
      return { channel: r.data?.channel ?? v.channel, mode: r.data?.mode ?? v.mode, components: r.data?.components ?? v.components };
    },
    invalidate: () => [keys.updates()],
  }),
};

// --- Wolf page

export interface WolfEntry {
  etag: string;
  wolf: Record<string, unknown>;
}
export type PromptRow = Awaited<ReturnType<Api["wolves"]["listPrompts"]>>["prompts"][number];

/** What the wolf-host settings save says (kept for when the settings op is wired; the wording is the one the owner sees today). */
export const SETTINGS_SAVED = (wolf: string): string => `Saved to wolf.yaml for ${wolf} only. Takes effect after the wolf restarts.`;
export const SETTINGS_NOT_SAVED = "Couldn't save; nothing changed.";

const wolfKey = (name: string) => ["pack", "wolf", name] as const;
const promptsKey = (name: string) => ["pack", "wolf", name, "prompts"] as const;

export const wolfQueries = {
  settings: frameQueries.wolfSettings,
  wolf: (api: Api, name: string): QueryDef<WolfEntry> => ({
    queryKey: [...wolfKey(name)],
    queryFn: async ({ signal }) => {
      const r = await api.wolves.get({ path: { name } }, { signal });
      return { etag: r.etag, wolf: r.wolf };
    },
  }),
  prompts: (api: Api, name: string): QueryDef<PromptRow[]> => ({
    queryKey: [...promptsKey(name)],
    queryFn: async ({ signal }) => (await api.wolves.listPrompts({ path: { name } }, { signal })).prompts,
  }),
};

export const wolfMutations = {
  putPrompt: (api: Api): MutationDef<{ name: string; id: string; text: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.putPrompts({ path: { name: v.name, id: v.id }, body: { text: v.text } }, { ifMatch: v.etag }),
    invalidate: (v) => [[...promptsKey(v.name)]],
    invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [[...promptsKey(v.name)]] : []),
  }),
  resetPrompt: (api: Api): MutationDef<{ name: string; id: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.resetPrompt({ path: { name: v.name, id: v.id } }, { ifMatch: v.etag }),
    invalidate: (v) => [[...promptsKey(v.name)]],
    invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [[...promptsKey(v.name)]] : []),
  }),
  updateWolf: (api: Api): MutationDef<{ name: string; body: Record<string, unknown>; etag: string }, unknown> => ({
    mutationFn: (v) => api.wolves.update({ path: { name: v.name }, body: v.body }, { ifMatch: v.etag }),
    invalidate: (v) => [[...wolfKey(v.name)], keys.wolves(), keys.machines()],
    invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [[...wolfKey(v.name)]] : []),
  }),
  putWolfSettings: frameMutations.putWolfSettings,
  retireWolf: (api: Api): MutationDef<{ name: string; etag: string; reassignTo?: string }, unknown> => ({
    mutationFn: (v) => api.wolves.retire({ path: { name: v.name }, ...(v.reassignTo ? { body: { reassignTo: v.reassignTo } } : {}) }, { ifMatch: v.etag }),
    invalidate: (v) => [[...wolfKey(v.name)], keys.wolves(), keys.machines(), keys.health()],
    invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [[...wolfKey(v.name)], keys.wolves()] : []),
  }),
};

export const keyUsesKey = (): QueryKey => ["pack", "key-uses"];
export const keyUsesQueries = {
  /** The hub's pack-wide "Use for" ticks: `{ provider: { cap: false } }`, absent = on. */
  keyUses: (api: Api): QueryDef<Record<string, Record<string, boolean>>> => ({
    queryKey: keyUsesKey(),
    queryFn: async () => (await api.pack.keyUses()).uses,
  }),
};
export const keyUsesMutations = {
  /** `slot` set: this computer's wolfd (no hub); otherwise the hub's pack-wide route. */
  setKeyUse: (api: Api): MutationDef<{ provider: string; slot: string | null; uses: Record<string, boolean> }, unknown> => ({
    mutationFn: (v) =>
      v.slot !== null
        ? api.localKeys.set({ path: { slot: v.slot }, body: { uses: v.uses } })
        : api.pack.setKeyUses({ body: { provider: v.provider, uses: v.uses } }),
    invalidate: (v) => [v.slot !== null ? localKeysKey() : keyUsesKey()],
    invalidateOnError: (v) => [v.slot !== null ? localKeysKey() : keyUsesKey()],
  }),
};

// --- Live load watch (work-wolfpack-HS267tK)

/** Renews (or with `on` false drops) this tab's live-load lease. false: an old hub (404/405, remembered for the session) or an unreachable one.
 * The first PUT is the probe: calls made while it is in flight wait for it, so an old hub sees one request and no DELETE. A 2xx tells the event hub
 * it may ask for presence.load; until then (and on an old hub) the events subscription is what it was before this feature. */
async function watchCall(api: Api, on: boolean, watchId: string): Promise<boolean> {
  const st = watchState(api);
  if (st.probe) await st.probe;
  if (st.oldHub) return false;
  if (!on && !typeSupported("presence.load")) return false;
  const call = async (): Promise<boolean> => {
    try {
      await (on ? api.presence.watch(undefined, { watchId }) : api.presence.unwatch(undefined, { watchId }));
      if (on) setTypeSupported("presence.load", true);
      return true;
    } catch (e) {
      if (e instanceof V1ClientError && (e.status === 404 || e.status === 405)) {
        st.oldHub = true;
        setTypeSupported("presence.load", false); // a hub rolled back after support was known: stop asking for the stream
      }
      return false;
    }
  };
  if (!on || typeSupported("presence.load")) return call();
  let ok = false;
  st.probe = call().then((r) => void (ok = r));
  await st.probe;
  st.probe = undefined;
  return ok;
}
export const watchPack = (api: Api, watchId: string) => watchCall(api, true, watchId);
export const unwatchPack = (api: Api, watchId: string) => watchCall(api, false, watchId);
export const readLoadHistory = async (api: Api) => {
  try {
    return await api.presence.loadHistory();
  } catch {
    return undefined;
  }
};
/** For tests: forget that the hub is old. */
export const resetOldHub = (): void => {
  resetWatchState();
  setTypeSupported("presence.load", false);
};

// Whole-machine update commands: update.run {force?, clearFailed?} and update.rollback. The machine answers once the update is started; its phases come back through presence.
type UpdateCommand = Parameters<Api["machines"]["command"]>[0]["body"];
const refreshAfterUpdate = () => [keys.machines(), keys.health(), keys.updates()];

export const updateMutations = {
  /** Update the machine to its channel's bundle. `force`: restart wolfd now even if wolves are busy. `clearFailed`: Retry after a failure. */
  runMachineUpdate: (api: Api): MutationDef<{ machine: string; force?: boolean; clearFailed?: boolean; channel?: "stable" | "main" }, unknown> => ({
    mutationFn: async (v) => {
      const r = await ranUpdate(
        api.machines.command({
          path: { id: v.machine },
          body: {
            kind: "update.run",
            args: { ...(v.channel ? { channel: v.channel } : {}), ...(v.force ? { force: true } : {}), ...(v.clearFailed ? { clearFailed: true } : {}) },
          } as UpdateCommand,
        }),
      );
      markPendingUpdate(v.machine);
      return r;
    },
    invalidate: refreshAfterUpdate,
  }),
  /** Put the previous version back (update.rollback). */
  rollbackMachine: (api: Api): MutationDef<{ machine: string }, unknown> => ({
    mutationFn: async (v) => {
      const r = await ranCommand(api.machines.command({ path: { id: v.machine }, body: { kind: "update.rollback", args: {} } as UpdateCommand }));
      markPendingUpdate(v.machine);
      return r;
    },
    invalidate: refreshAfterUpdate,
  }),
};

export type SendKeysApi = Pick<Api, "sendKeys">;
/** `scope`: the demo scenario, so sample rows never share a cache entry with real ones. */
const sendKeysKey = (scope: string): QueryKey => ["pack", "send-keys", scope];

export const sendKeyQueries = {
  sendKeys: (api: SendKeysApi, scope: string): QueryDef<SendKey[]> => ({
    queryKey: sendKeysKey(scope),
    queryFn: async () => (await api.sendKeys.list()).items,
  }),
};

export const sendKeyMutations = {
  /** The secret goes only to `onKey`: a mutation's result stays in the query cache, so this one has none. */
  create: (api: SendKeysApi, scope: string): MutationDef<{ wolf: string; label: string; onKey: (key: string) => void }, void> => ({
    mutationFn: async ({ onKey, ...body }) => onKey((await api.sendKeys.create({ body })).key),
    invalidate: () => [sendKeysKey(scope)],
  }),
  revoke: (api: SendKeysApi, scope: string): MutationDef<{ id: string }, unknown> => ({
    mutationFn: (v) => api.sendKeys.revoke({ path: { id: v.id } }),
    invalidate: () => [sendKeysKey(scope)],
  }),
};
