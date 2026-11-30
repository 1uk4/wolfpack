import { describe, it, expect, vi } from "vitest";
import { diff, folderFieldDrift, buildRemoteApplyScript, resolveFolderDeviceIds } from "./mesh-reconcile.js";
import {
  planMesh,
  allocatePorts,
  denFolderId,
  isManagedFolderId,
  type PlanInput,
  type DeviceRegistry,
} from "./mesh.js";

const registry: DeviceRegistry = {
  devices: {
    hub: { role: "hub", host: "local", deviceId: "HUB", addr: "tcp://100.64.0.1:22000" },
    LIBRARIAN: { role: "librarian", host: "host-a", deviceId: "LIB", tcpPort: 22000, guiPort: 8384, addr: "tcp://100.64.0.2:22000" },
    ALPHA: { role: "wolf", host: "host-a", deviceId: "ALPHA", tcpPort: 22001, guiPort: 8385, addr: "tcp://100.64.0.2:22001" },
    WORK: { role: "wolf", host: "host-a", deviceId: "WRK", tcpPort: 22002, guiPort: 8386, addr: "tcp://100.64.0.2:22002" },
  },
};

const input: PlanInput = {
  registry,
  wolvesRoot: "/home/dev/wolves",
  wolves: [
    { id: "LIBRARIAN", name: "librarian", host: "host-a", role: "librarian" },
    { id: "ALPHA", name: "alpha", host: "host-a", role: "wolf" },
    { id: "WORK", name: "work", host: "host-a", role: "wolf" },
    { id: "LOCAL1", name: "luk4", host: "local", role: "wolf" },
  ],
};

const plan = planMesh(input);
const byKey = (k: string) => plan.find((p) => p.key === k)!;

describe("planMesh - den backups only", () => {
  it("local wolves are not their own Syncthing devices", () => {
    expect(plan.find((p) => p.key === "LOCAL1")).toBeUndefined();
  });

  it("each wolf peers only with the hub", () => {
    expect(byKey("ALPHA").peers.map((p) => p.key)).toEqual(["hub"]);
  });

  it("den backup: wolf sendonly -> hub receiveonly", () => {
    const den = byKey("ALPHA").folders.find((f) => f.id === denFolderId("host-a", "ALPHA"))!;
    expect(den.type).toBe("sendonly");
    expect(den.path).toBe("/home/wolf-ALPHA/den");
    const hubDen = byKey("hub").folders.find((f) => f.id === "den-host-a-ALPHA")!;
    expect(hubDen.type).toBe("receiveonly");
    expect(hubDen.path).toBe("/home/dev/wolves/host-a/alpha/den");
  });

  it("never plans kb-* or ops-* folders, on any instance", () => {
    const ids = plan.flatMap((p) => p.folders.map((f) => f.id));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id.startsWith("den-"))).toBe(true);
    expect(ids.some((id) => id.startsWith("kb-") || id.startsWith("ops-"))).toBe(false);
  });

  it("keeps one den id per provisioned remote wolf", () => {
    expect(byKey("hub").folders.map((f) => f.id).sort()).toEqual([
      "den-host-a-ALPHA",
      "den-host-a-LIBRARIAN",
      "den-host-a-WORK",
    ]);
  });
});

describe("allocatePorts", () => {
  it("picks the lowest free pair on a host", () => {
    expect(allocatePorts(registry, "host-a")).toEqual({ tcpPort: 22003, guiPort: 8387 });
  });
  it("starts at base on an empty host", () => {
    expect(allocatePorts(registry, "fresh-host")).toEqual({ tcpPort: 22000, guiPort: 8384 });
  });
});

describe("isManagedFolderId (prune guard)", () => {
  it("matches den- ids only; kb-/ops- are never pruned", () => {
    expect(isManagedFolderId("den-host-a-ALPHA")).toBe(true);
    expect(isManagedFolderId("kb-wolfpack")).toBe(false);
    expect(isManagedFolderId("ops-inbox-alpha")).toBe(false);
    expect(isManagedFolderId("ops-receipts-alpha")).toBe(false);
    expect(isManagedFolderId("my-personal-photos")).toBe(false);
  });
});

describe("drift diff (checkMesh) never touches kb-/ops- folders", () => {
  it("does not report kb-*/ops-* as stale, but reports a stale den- id; missing den still reported", () => {
    const live = new Set(["kb-wolfpack", "kb-personal", "ops-inbox-alpha", "ops-receipts-alpha", "den-host-a-OLD", "den-host-a-ALPHA", "photos"]);
    const d = diff("ALPHA", new Set(["den-host-a-ALPHA", "den-host-a-NEW"]), live);
    expect(d.stale).toEqual(["den-host-a-OLD"]);
    expect(d.missing).toEqual(["den-host-a-NEW"]);
  });
});

describe("field-level drift report (mesh --check)", () => {
  const desired = [{ id: "den-my-hub-W1hOrJ", path: "/w/my-hub/alpha/den", type: "receiveonly", deviceIds: ["HUB", "WOLF"] }];
  const live = (over: object = {}) => [{
    id: "den-my-hub-W1hOrJ", path: "/w/my-hub/alpha/den", type: "receiveonly",
    devices: [{ deviceID: "HUB" }, { deviceID: "WOLF" }], ...over,
  }];
  it("a matching folder is no drift", () => {
    expect(folderFieldDrift(desired, live())).toEqual([]);
  });
  it("reports a different device list, type and path", () => {
    expect(folderFieldDrift(desired, live({ devices: [{ deviceID: "HUB" }, { deviceID: "ROOTVPS" }] })))
      .toEqual(["den-my-hub-W1hOrJ: devices +[WOLF] -[ROOTVPS]"]);
    expect(folderFieldDrift(desired, live({ type: "sendonly", path: "/elsewhere" }))).toEqual([
      "den-my-hub-W1hOrJ: type sendonly -> receiveonly",
      "den-my-hub-W1hOrJ: path /elsewhere -> /w/my-hub/alpha/den",
    ]);
  });
  it("ignores folders that are not live (that is 'missing', not 'changed')", () => {
    expect(folderFieldDrift(desired, [])).toEqual([]);
  });
});

describe("applyRemote script", () => {
  it("creates the .stfolder marker and chown -R for den folders", () => {
    const script = buildRemoteApplyScript("ALPHA", byKey("ALPHA"), registry);
    expect(script).toContain('mkdir -p "/home/wolf-ALPHA/den/.stfolder"');
    expect(script).toContain('chown -R wolf-ALPHA:wolf-ALPHA "/home/wolf-ALPHA/den"');
    expect(script).toContain("den-host-a-ALPHA");
    expect(script).not.toMatch(/kb-|ops-/);
  });
});

describe("resolveFolderDeviceIds", () => {
  it("warns when a device key is missing from devices.yaml, and drops it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = { id: "den-x", path: "/p", type: "sendonly" as const, deviceIds: ["ALPHA", "GHOST"] };
    expect(resolveFolderDeviceIds(f, "ALPHA", registry)).toEqual(["ALPHA"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("GHOST");
    warn.mockRestore();
  });
});
