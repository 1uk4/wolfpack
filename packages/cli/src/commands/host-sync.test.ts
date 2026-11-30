import { describe, it, expect, vi, beforeEach } from "vitest";

type Folder = { id: string; path: string; type: string; devices: Array<{ deviceID: string }> };
const hub: { folders: Folder[] } = { folders: [] };
const writes: string[] = [];
const ssh: string[] = [];

vi.mock("../syncthing.js", () => ({
  readLocalSyncthing: () => ({ url: "http://x", apiKey: "k" }),
  SyncthingRest: class {
    listFolders = async () => hub.folders.map((f) => ({ ...f, devices: [...f.devices] }));
    putFolder = async () => { writes.push("putFolder"); };
    putDevice = async () => { writes.push("putDevice"); };
    deleteFolder = async () => { writes.push("deleteFolder"); };
  },
}));
vi.mock("../ssh-helper.js", () => ({
  scpToHost: () => { ssh.push("scp"); },
  execSsh: () => { ssh.push("exec"); return { code: 0, stdout: "", stderr: "" }; },
}));
// Real config and mesh registry, read from a temp HOME (set before the modules read os.homedir()).
vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "host-sync-"));
  fs.mkdirSync(path.join(home, ".wolfpack"));
  fs.writeFileSync(path.join(home, ".wolfpack", "devices.yaml"), "devices:\n  W1hOrJ:\n    role: wolf\n    host: my-hub\n    deviceId: WOLFINSTANCE\n");
  process.env.HOME = home;
});

import { ensureDenMirror } from "./host-sync.js";

const live = (): Folder => ({
  id: "den-my-hub-W1hOrJ",
  path: "/home/dev/wolves/my-hub/alpha/den",
  type: "receiveonly",
  devices: [{ deviceID: "MACID" }, { deviceID: "WOLFINSTANCE" }],
});

describe("ensureDenMirror (read-only)", () => {
  beforeEach(() => { hub.folders = []; writes.length = 0; ssh.length = 0; });

  it("leaves an existing den folder untouched: path, type and devices unchanged, no writes, no VPS root syncthing", async () => {
    hub.folders = [live()];
    const before = JSON.stringify(hub.folders);
    const r = await ensureDenMirror("my-hub", { id: "W1hOrJ", name: "alpha" });
    expect(r.folderId).toBe("den-my-hub-W1hOrJ");
    expect(r.macDen).toBe("/home/dev/wolves/my-hub/alpha/den");
    expect(r.warnings).toEqual([]);
    expect(writes).toEqual([]);
    expect(ssh).toEqual([]);
    expect(JSON.stringify(hub.folders)).toBe(before);
    const f = hub.folders[0]!;
    expect(f.path).toBe("/home/dev/wolves/my-hub/alpha/den");
    expect(f.type).toBe("receiveonly");
    expect(f.devices.map((d) => d.deviceID)).toEqual(["MACID", "WOLFINSTANCE"]);
  });

  it("refuses (pointing at `wolfpack mesh`) when the folder is missing, and creates nothing, incl. no <host>-<wolf>-den", async () => {
    await expect(ensureDenMirror("my-hub", { id: "W1hOrJ", name: "alpha" })).rejects.toThrow(/wolfpack mesh/);
    expect(writes).toEqual([]);
    expect(ssh).toEqual([]);
    expect(hub.folders).toEqual([]);
  });

  it("warns (does not fail or write) on a non-receiveonly folder missing the wolf's device", async () => {
    hub.folders = [{ ...live(), type: "sendonly", devices: [{ deviceID: "MACID" }, { deviceID: "ROOTVPS" }] }];
    const before = JSON.stringify(hub.folders);
    const r = await ensureDenMirror("my-hub", { id: "W1hOrJ", name: "alpha" });
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/sendonly.*receiveonly/);
    expect(r.warnings[1]).toContain("WOLFINSTANCE");
    expect(writes).toEqual([]);
    expect(JSON.stringify(hub.folders)).toBe(before);
  });
});
