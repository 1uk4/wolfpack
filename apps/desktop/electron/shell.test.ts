/**
 * Seams: preload.cjs (the window.wolfpack bridge, run in vm with a stub contextBridge/ipcRenderer), window-options.cjs (pure window policy)
 * and main.cjs (run in vm with a stub electron: window wiring, IPC guards, updater checks, single-instance lock).
 * Misses: real Electron IPC and rendering. Menu, tray and runtime startup are glue over modules with their own tests.
 */
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const { consoleWindowOptions, wizardWindowOptions, externalUrlAllowed, permissionAllowed, zoomStep, clampZoom } = nodeRequire("./window-options.cjs");

// ---------- preload ----------

function runPreload(argv: string[]) {
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  const sent: unknown[][] = [];
  const invoked: unknown[][] = [];
  const ipcRenderer = {
    send: (...a: unknown[]) => void sent.push(a),
    invoke: (...a: unknown[]) => (invoked.push(a), Promise.resolve(null)),
    on: (ch: string, l: (...a: unknown[]) => void) => void (listeners.get(ch) ?? listeners.set(ch, new Set()).get(ch)!).add(l),
    removeListener: (ch: string, l: (...a: unknown[]) => void) => void listeners.get(ch)?.delete(l),
  };
  let api: any;
  const contextBridge = { exposeInMainWorld: (_n: string, a: unknown) => (api = a) };
  const stubRequire = (m: string) => (m === "electron" ? { contextBridge, ipcRenderer } : nodeRequire(m));
  const src = readFileSync(join(here, "preload.cjs"), "utf8");
  vm.runInNewContext(`(function(require, process){${src}\n})`, {})(stubRequire, { platform: "darwin", argv });
  return { api, listeners, sent, invoked };
}

describe("preload bridge", () => {
  const base = [
    "checkForUpdates",
    "expandWindow",
    "getUpdateState",
    "getZoom",
    "installUpdate",
    "notify",
    "onNavigate",
    "onUpdateStatus",
    "onZoom",
    "platform",
    "singleMac",
  ];
  it("exposes exactly the base keys and no app or setup in a plain window", () => {
    expect(Object.keys(runPreload([]).api).sort()).toEqual(base);
  });
  it("adds the local app settings only in single-mac mode", () => {
    const { api } = runPreload(["--wolfpack-single-mac"]);
    expect(api.singleMac).toBe(true);
    expect(Object.keys(api.app).sort()).toEqual([
      "changeKey",
      "checkForUpdates",
      "copyDiagnostics",
      "folders",
      "getUpdateState",
      "installUpdate",
      "loginItem",
      "onUpdateStatus",
      "reset",
      "resetAppUi",
      "showFolder",
      "updateChannel",
    ]);
  });
  it("gives a remote window only the update calls", () => {
    const { api } = runPreload(["--wolfpack-remote"]);
    expect(Object.keys(api.app).sort()).toEqual(["checkForUpdates", "getUpdateState", "installUpdate", "onUpdateStatus", "remote", "updateChannel"]);
  });
  it("gives the wizard a setup bridge and no app", () => {
    const { api } = runPreload(["--wolfpack-single-mac", "--wolfpack-setup"]);
    expect(api.app).toBeUndefined();
    expect(Object.keys(api.setup).sort()).toEqual(["checkKey", "finish", "info", "openExternal", "suggestedName"]);
  });
  it("maps each method to its channel", async () => {
    const { api, sent, invoked } = runPreload(["--wolfpack-single-mac"]);
    api.expandWindow();
    api.installUpdate();
    api.notify({ key: "k" });
    api.getZoom();
    api.app.loginItem.set(1);
    api.app.updateChannel.checkMain();
    expect(sent).toEqual([["wolfpack:expand-window"], ["wolfpack:update-install"], ["wolfpack:notify", { key: "k" }]]);
    expect(invoked).toEqual([["wolfpack:zoom:get"], ["wolfpack:app:set-login-item", false], ["wolfpack:app:check-main", undefined]]);
  });
  it("unsubscribes exactly the listener it added and hides the event", () => {
    const { api, listeners } = runPreload([]);
    const got: unknown[] = [];
    const off1 = api.onZoom((z: number) => got.push(z));
    const off2 = api.onZoom(() => {});
    const [first] = [...listeners.get("wolfpack:zoom")!];
    first({ secret: true }, 1.25);
    expect(got).toEqual([1.25]);
    off1();
    expect(listeners.get("wolfpack:zoom")!.size).toBe(1);
    off2();
    expect(listeners.get("wolfpack:zoom")!.size).toBe(0);
  });
});

// ---------- window policy ----------

describe("window policy", () => {
  const opts = (platform: string, extra = {}) =>
    consoleWindowOptions({ platform, title: "T", preload: "/p.cjs", hasSupervisor: false, remote: false, ...extra });
  it("uses inset traffic lights on macOS and a window-controls overlay without a height elsewhere", () => {
    const mac = opts("darwin");
    expect(mac.titleBarStyle).toBe("hiddenInset");
    expect(mac.trafficLightPosition).toEqual({ x: 16, y: 22.5 });
    expect(mac.titleBarOverlay).toBeUndefined();
    expect(mac.autoHideMenuBar).toBeUndefined();
    const win = opts("win32");
    expect(win.titleBarStyle).toBe("hidden");
    expect(win.titleBarOverlay).toEqual({ color: "#141414", symbolColor: "#e5e5e5" });
    expect("height" in win.titleBarOverlay).toBe(false);
    expect(win.autoHideMenuBar).toBe(true);
  });
  it("keeps the renderer sandboxed and picks the preload argument by mode", () => {
    const o = opts("darwin", { hasSupervisor: true });
    expect(o.webPreferences).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: "/p.cjs",
      additionalArguments: ["--wolfpack-single-mac"],
    });
    expect(opts("darwin", { remote: true }).webPreferences.additionalArguments).toEqual(["--wolfpack-remote"]);
    expect(opts("darwin").webPreferences.additionalArguments).toEqual([]);
    expect([o.width, o.height, o.minWidth, o.minHeight, o.show]).toEqual([1440, 900, 640, 600, false]);
  });
  it("gives the setup wizard the same sandboxed prefs and the setup flag", () => {
    const w = wizardWindowOptions({ platform: "darwin", title: "T", preload: "/p.cjs" });
    expect(w.webPreferences).toEqual({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: "/p.cjs",
      additionalArguments: ["--wolfpack-setup"],
    });
  });
  it("lets only http, https and mailto links leave the app", () => {
    for (const ok of ["https://a.test/x", "http://a.test", "mailto:a@b.test"]) expect(externalUrlAllowed(ok)).toBe(true);
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "ms-msdt:/id", "smb://host/share", "not a url", ""])
      expect(externalUrlAllowed(bad)).toBe(false);
  });
  it("grants only listed permissions to the app's own origin", () => {
    const app = "http://127.0.0.1:4000/";
    for (const p of ["media", "clipboard-sanitized-write", "local-fonts"]) expect(permissionAllowed(p, "http://127.0.0.1:4000/x", app)).toBe(true);
    expect(permissionAllowed("media", "http://evil.test/", app)).toBe(false);
    expect(permissionAllowed("geolocation", "http://127.0.0.1:4000/", app)).toBe(false);
    expect(permissionAllowed("media", undefined, app)).toBe(false);
  });
  it("walks the zoom ladder and stops at both ends", () => {
    expect(zoomStep(1, 1)).toBe(1.1);
    expect(zoomStep(1, -1)).toBe(0.9);
    expect(zoomStep(2, 1)).toBe(2);
    expect(zoomStep(0.75, -1)).toBe(0.75);
    expect(zoomStep(1.0004, 1)).toBe(1.1);
    expect(clampZoom(5)).toBe(2);
    expect(clampZoom(0.1)).toBe(0.75);
  });
});

// ---------- main.cjs ----------

type Fn = (...a: any[]) => any;
const tmps: string[] = [];
afterEach(() => tmps.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

type Sup = { calls: string[]; stop: () => Promise<void>; killAllSync: () => void; [k: string]: any };
type MainOpts = {
  mint?: () => string | Promise<string>;
  env?: Record<string, string>;
  packaged?: boolean;
  lock?: boolean;
  checkResult?: () => Promise<unknown>;
  runtime?: "ready" | "wizard";
  updateFails?: boolean;
  installThrows?: boolean;
  stopGate?: Promise<void>;
};

function runMain(o: MainOpts = {}) {
  const userData = mkdtempSync(join(tmpdir(), "wp-shell-"));
  tmps.push(userData);
  const ipc = new Map<string, Fn>();
  const exits: number[] = [];
  const windows: any[] = [];
  const dialogs: any[] = [];
  const opened: string[] = [];
  const calls: string[] = [];
  const appHandlers = new Map<string, Fn>();
  const powerHandlers = new Map<string, Fn>();
  const supervisors: Sup[] = [];
  let setupRuns = 0;
  const ipcMain = { handle: (c: string, f: Fn) => ipc.set(c, f), on: (c: string, f: Fn) => ipc.set(c, f), removeHandler: (c: string) => ipc.delete(c) };
  class BrowserWindow {
    handlers = new Map<string, Fn>();
    zoom = 1;
    bounds = { x: 10, y: 20, width: 700, height: 500 };
    sent: unknown[][] = [];
    perm: Record<string, Fn> = {};
    mainFrame = { url: "" };
    webContents: any;
    close() {}
    constructor(public options: any) {
      const self = this;
      this.webContents = {
        mainFrame: self.mainFrame,
        session: { setPermissionRequestHandler: (f: Fn) => (self.perm.request = f), setPermissionCheckHandler: (f: Fn) => (self.perm.check = f) },
        on: (n: string, f: Fn) => void self.handlers.set(n, f),
        setWindowOpenHandler: () => {},
        send: (...a: unknown[]) => void self.sent.push(a),
        getZoomFactor: () => self.zoom,
        setZoomFactor: (z: number) => void (self.zoom = z),
      };
      windows.push(this);
    }
    static getAllWindows = () => windows;
    static getFocusedWindow = () => null;
    static fromWebContents = (wc: unknown) => windows.find((w) => w.webContents === wc) ?? null;
    once() {}
    on() {}
    loadURL() {}
    loadFile() {}
    isDestroyed = () => false;
    getBounds() {
      return { ...this.bounds };
    }
    setBounds(b: any) {
      this.bounds = b;
    }
  }
  const updaterEvents = new Map<string, Fn>();
  const autoUpdater: any = Object.assign({
    handlers: {} as Record<string, Fn>,
    on() {},
    checkForUpdates: o.checkResult ?? (() => Promise.resolve({ updateInfo: { version: "1.0.0" } })),
    setFeedURL() {},
    quitAndInstall() {
      calls.push("quitAndInstall");
      if (o.installThrows) throw new Error("nope");
    },
  });
  const updaterOn = autoUpdater.on;
  autoUpdater.on = (ev: string, f: Fn) => {
    updaterEvents.set(ev, f);
    updaterOn();
  };
  const app = {
    isPackaged: o.packaged ?? false,
    setName() {},
    setPath() {},
    on: (n: string, f: Fn) => void appHandlers.set(n, f),
    quit: () => void calls.push("app.quit"),
    getVersion: () => "1.0.0",
    dock: undefined,
    getPath: (n: string) => (n === "home" ? userData : join(userData, n)),
    requestSingleInstanceLock: () => o.lock ?? true,
    exit: (c: number) => void exits.push(c),
    whenReady: () => (o.lock === false ? new Promise(() => {}) : Promise.resolve()),
    getLoginItemSettings: () => ({ wasOpenedAtLogin: false }),
  };
  const electron = {
    app,
    BrowserWindow,
    ipcMain,
    Notification: class {},
    Tray: class {},
    nativeImage: {},
    clipboard: {},
    Menu: { buildFromTemplate: (t: unknown) => t, setApplicationMenu() {} },
    shell: { openExternal: (u: string) => void opened.push(u) },
    dialog: {
      showMessageBox: (...a: unknown[]) => (dialogs.push(a), o.updateFails ? new Promise(() => {}) : Promise.resolve({ response: 0 })),
      showErrorBox() {},
    },
    powerMonitor: { on: (n: string, f: Fn) => void powerHandlers.set(n, f) },
  };
  const fakeProcess = {
    env: { ...o.env },
    platform: "darwin",
    pid: 1,
    execPath: "/electron",
    resourcesPath: userData,
    argv: [],
    on() {},
    stdout: { on() {} },
    getSystemVersion: () => "1",
  };
  const file = join(here, "main.cjs");
  const fakeSupervisor = (): Sup => {
    const sup: Sup = {
      calls,
      urls: { hubd: "http://127.0.0.1:4100", workerd: "http://127.0.0.1:4101" },
      mintWindowCode: o.mint ?? (() => "c"),
      status: () => ({ running: true }),
      onChange() {},
      curate: async () => ({ skipped: "x" }),
      start: async () => {},
      stop: async () => {
        calls.push("stop");
        await o.stopGate;
      },
      killAllSync: () => void calls.push("killAllSync"),
    };
    supervisors.push(sup);
    return sup;
  };
  // Boundary stand-ins: the runtime processes, the first-run setup steps that start them, and the data migration. Everything else is real.
  const stubs: Record<string, () => unknown> = o.runtime
    ? {
        "./supervisor.cjs": () => ({ createSupervisor: fakeSupervisor }),
        "./migrate.cjs": () => ({
          runUpdate: async () => (o.updateFails ? { ok: false, stage: "backup", error: "boom", restored: false, backupDir: "/x" } : { ok: true }),
        }),
        "./tray.cjs": () => ({ ...nodeRequire("./tray.cjs"), createTray: () => ({ refresh() {}, destroy() {} }) }),
        "./setup.cjs": () => ({
          ...nodeRequire("./setup.cjs"),
          needsSetup: () => o.runtime === "wizard",
          readWolfId: () => "wolf",
          readSetup: () => ({ wolfName: "wolf", domains: [] }),
          resolveFinishKey: async () => ({ ok: true, key: "k" }),
          runSetup: async (_a: unknown, opts: any) => (setupRuns++, opts.onCreate(fakeSupervisor()), supervisors[0]),
        }),
      }
    : {};
  const req = (m: string) =>
    stubs[m] ? stubs[m]() : m === "electron" ? electron : m === "electron-updater" ? { autoUpdater } : nodeRequire(m.startsWith(".") ? resolve(here, m) : m);
  const noTimer = () => ({ unref() {} });
  const src = readFileSync(file, "utf8");
  const ctx = { URL, Promise, setInterval: noTimer, clearInterval() {}, setTimeout: noTimer, console: { log() {} } };
  vm.runInNewContext(`(function(require, process, __dirname){${src}\n})`, ctx, { filename: file })(req, fakeProcess, here);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const fromPage = (url: string) => {
    const frame = { url };
    return { sender: { mainFrame: frame }, senderFrame: frame };
  };
  return {
    ipc,
    exits,
    windows,
    dialogs,
    opened,
    settle,
    fromPage,
    userData,
    app,
    calls,
    appHandlers,
    powerHandlers,
    supervisors,
    updaterEvents,
    setupRuns: () => setupRuns,
  };
}

describe("main shell", () => {
  const DEV = { WOLFPACK_DEV_URL: "http://localhost:3999" };

  it("exits and opens no window when another instance holds the lock", async () => {
    const m = runMain({ lock: false });
    await m.settle();
    expect(m.exits).toEqual([0]);
    expect(m.windows).toEqual([]);
  });

  it("denies permissions and external navigation, and answers zoom keys from the ladder", async () => {
    const m = runMain({ env: DEV });
    await m.settle();
    const [w] = m.windows;
    expect(w.options.webPreferences.sandbox).toBe(true);
    expect(w.perm.check({}, "media", "http://localhost:3999/", { requestingUrl: "http://localhost:3999/" })).toBe(true);
    expect(w.perm.check({}, "media", "http://evil.test/", { requestingUrl: "http://evil.test/" })).toBe(false);
    const granted: boolean[] = [];
    w.perm.request({}, "geolocation", (g: boolean) => granted.push(g), { requestingUrl: "http://localhost:3999/" });
    expect(granted).toEqual([false]);
    const nav = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    w.handlers.get("will-navigate")(nav, "https://example.com/");
    expect(nav.prevented).toBe(true);
    expect(m.opened).toEqual(["https://example.com/"]);
    for (const bad of ["file:///etc/passwd", "ms-msdt:/id", "::bad::"]) {
      const n = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      w.handlers.get("will-navigate")(n, bad);
      expect(n.prevented).toBe(true);
    }
    expect(m.opened).toEqual(["https://example.com/"]);
    const key = (k: string, extra = {}) => {
      const e = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      w.handlers.get("before-input-event")(e, { type: "keyDown", meta: true, key: k, ...extra });
      return e.prevented;
    };
    expect(key("=")).toBe(true);
    expect(w.zoom).toBe(1.1);
    expect(w.sent.at(-1)).toEqual(["wolfpack:zoom", 1.1]);
    expect(key("-")).toBe(true);
    expect(key("-")).toBe(true);
    expect(w.zoom).toBe(0.9);
    expect(key("0")).toBe(true);
    expect(w.zoom).toBe(1);
    expect(key("x")).toBe(false);
    expect(key("=", { meta: false })).toBe(false);
  });

  it("widens a narrow window to 928 and leaves a wide one alone", async () => {
    const m = runMain({ env: DEV });
    await m.settle();
    const [w] = m.windows;
    const ev = { sender: w.webContents };
    m.ipc.get("wolfpack:expand-window")!(ev);
    expect(w.bounds).toEqual({ x: 10, y: 20, width: 928, height: 500 });
    w.bounds.width = 1200;
    m.ipc.get("wolfpack:expand-window")!(ev);
    expect(w.bounds.width).toBe(1200);
  });

  describe("checkForUpdates over IPC", () => {
    const check = (m: ReturnType<typeof runMain>, url = "http://localhost:3999/") => m.ipc.get("wolfpack:update-check")!(m.fromPage(url));
    it("says updates are off in an unpackaged build", async () => {
      const m = runMain({ env: DEV });
      await m.settle();
      expect(await check(m)).toEqual({ ok: false, error: "Updates are off in this build" });
    });
    it("refuses a caller that is not the app origin", async () => {
      const m = runMain({ env: DEV, packaged: true });
      await m.settle();
      expect(await check(m, "http://evil.test/")).toEqual({ ok: false, error: "Not allowed" });
    });
    it("reports a check already under way", async () => {
      const m = runMain({ env: DEV, packaged: true, checkResult: () => new Promise(() => {}) });
      await m.settle();
      expect(await check(m)).toEqual({ ok: true, note: "An update is already in progress." });
    });
    it("names the newer version when a manual check finds one", async () => {
      const m = runMain({ env: DEV, packaged: true, checkResult: () => Promise.resolve({ updateInfo: { version: "2.0.0" } }) });
      await m.settle();
      expect(await check(m)).toEqual({ ok: true, note: "Downloading v2.0.0 in the background." });
    });
  });

  it("rejects wizard IPC from a foreign sender with the deny answers", async () => {
    const root = mkdtempSync(join(tmpdir(), "wp-wizard-"));
    tmps.push(root);
    const m = runMain({ packaged: true, env: { WOLFPACK_APP_HOME: join(root, "state"), WOLFPACK_APP_WOLVES: join(root, "wolves") } });
    for (let i = 0; i < 50 && !m.ipc.has("wolfpack:setup:finish"); i++) await m.settle();
    const foreign = m.fromPage("file:///elsewhere/index.html");
    expect(await m.ipc.get("wolfpack:setup:info")!(foreign)).toBeNull();
    expect(await m.ipc.get("wolfpack:setup:name")!(foreign)).toBe("");
    expect(await m.ipc.get("wolfpack:setup:check-key")!(foreign, "k")).toEqual({ ok: false, error: "Not allowed" });
    expect(await m.ipc.get("wolfpack:setup:finish")!(foreign, {})).toEqual({ ok: false, error: "Setup is already running." });
    m.ipc.get("wolfpack:setup:open-external")!(foreign, "https://console.anthropic.com/settings/keys");
    expect(m.opened).toEqual([]);
  });

  describe("with a running runtime", () => {
    const ENV = () => {
      const root = mkdtempSync(join(tmpdir(), "wp-rt-"));
      tmps.push(root);
      return { WOLFPACK_APP_HOME: join(root, "state"), WOLFPACK_APP_WOLVES: join(root, "wolves") };
    };
    const boot = async (extra: Partial<MainOpts> = {}) => {
      const m = runMain({ packaged: true, runtime: "ready", env: ENV(), ...extra });
      await m.settle();
      return m;
    };
    const APP = "http://127.0.0.1:4100/";
    const downloaded = (m: ReturnType<typeof runMain>) => m.updaterEvents.get("update-downloaded")!({ version: "2.0.0" });
    const install = (m: ReturnType<typeof runMain>, url = APP) => m.ipc.get("wolfpack:update-install")!(m.fromPage(url));
    const statuses = (m: ReturnType<typeof runMain>) => m.windows[0].sent.filter((s: any[]) => s[0] === "wolfpack:update-status").map((s: any[]) => s[1].type);

    it("kills the runtime before quitAndInstall", async () => {
      const m = await boot();
      downloaded(m);
      install(m);
      expect(m.calls.filter((c) => c === "killAllSync" || c === "quitAndInstall")).toEqual(["killAllSync", "quitAndInstall"]);
      expect(statuses(m)).toContain("installing");
    });

    it("still kills the runtime and reports an error when quitAndInstall throws", async () => {
      const m = await boot({ installThrows: true });
      downloaded(m);
      install(m);
      expect(m.calls).toContain("killAllSync");
      expect(statuses(m).at(-1)).toBe("error");
    });

    it("ignores install-now from a foreign sender and before anything is downloaded", async () => {
      const m = await boot();
      install(m);
      downloaded(m);
      install(m, "http://evil.test/");
      expect(m.calls).not.toContain("quitAndInstall");
      expect(m.calls).not.toContain("killAllSync");
    });

    it("holds the quit until stop() finishes, then lets the second quit through", async () => {
      let release!: () => void;
      const m = await boot({ stopGate: new Promise<void>((r) => (release = r)) });
      const beforeQuit = m.appHandlers.get("before-quit")!;
      const first = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      beforeQuit(first);
      expect(first.prevented).toBe(true);
      await m.settle();
      expect(m.calls).not.toContain("app.quit");
      release();
      await m.settle();
      expect(m.calls.filter((c) => c === "app.quit")).toEqual(["app.quit"]);
      const second = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      beforeQuit(second);
      expect(second.prevented).toBe(false);
    });

    it("opens no window when a shutdown stops the window code call", async () => {
      const m = await boot({ mint: () => Promise.reject(Object.assign(new Error("supervisor stopped"), { stopped: true })) });
      expect(m.windows).toEqual([]);
    });

    it("never holds the quit after a system shutdown", async () => {
      const m = await boot();
      m.powerHandlers.get("shutdown")!();
      expect(m.calls).toContain("killAllSync");
      const e = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      m.appHandlers.get("before-quit")!(e);
      expect(e.prevented).toBe(false);
    });

    it("just exits on quit while the failed-update dialog is open", async () => {
      const m = await boot({ updateFails: true });
      expect(m.dialogs.length).toBe(1);
      const e = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      m.appHandlers.get("before-quit")!(e);
      expect(e.prevented).toBe(false);
      expect(m.exits).toEqual([0]);
      expect(m.supervisors).toEqual([]);
    });

    it("answers app settings calls only to the console page's own top frame", async () => {
      const m = await boot();
      const call = m.ipc.get("wolfpack:app:folders")!;
      const denied = { ok: false, error: "Not allowed" };
      expect(await call(m.fromPage("http://evil.test/"))).toEqual(denied);
      const w = m.windows[0];
      const sub = { sender: w.webContents, senderFrame: { url: APP } };
      expect(await call(sub)).toEqual(denied);
      w.mainFrame.url = APP;
      expect(await call({ sender: w.webContents, senderFrame: w.mainFrame })).not.toEqual(denied);
    });
  });

  describe("first run", () => {
    it("starts no runtime before the wizard finishes, then refuses app calls from the wizard page", async () => {
      const root = mkdtempSync(join(tmpdir(), "wp-fr-"));
      tmps.push(root);
      const m = runMain({ packaged: true, runtime: "wizard", env: { WOLFPACK_APP_HOME: join(root, "s"), WOLFPACK_APP_WOLVES: join(root, "w") } });
      for (let i = 0; i < 50 && !m.ipc.has("wolfpack:setup:finish"); i++) await m.settle();
      expect(m.supervisors).toEqual([]);
      expect(m.setupRuns()).toBe(0);
      const wiz = m.windows[0];
      wiz.mainFrame.url = "file:///app/setup/index.html";
      const ev = { sender: wiz.webContents, senderFrame: wiz.mainFrame };
      expect(await m.ipc.get("wolfpack:setup:finish")!(ev, {})).toEqual({ ok: true });
      await m.settle();
      expect(m.setupRuns()).toBe(1);
      expect(await m.ipc.get("wolfpack:app:folders")!(ev)).toEqual({ ok: false, error: "Not allowed" });
    });
  });
});
