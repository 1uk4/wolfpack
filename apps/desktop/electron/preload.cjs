"use strict";

/**
 * Preload: the only bridge between the sandboxed renderer and the main process.
 * It exposes `window.wolfpack`; the console reads it in shared/shell/app-bridge.ts.
 *
 *   platform                         process.platform
 *   singleMac                        the app runs its own runtime on this Mac
 *   expandWindow()                   ask main to widen a narrow window
 *   onZoom(cb) / getZoom()           the zoom factor, pushed and on demand
 *   onUpdateStatus(cb)               updater steps; installUpdate(), getUpdateState(), checkForUpdates()
 *   notify(n) / onNavigate(cb)       needs-you notifications and their click-through
 *   app                              local or remote settings calls (see below)
 *   setup                            the first-run wizard window only
 *
 * Every on* subscriber returns a function that removes exactly the listener it added.
 * ipcRenderer and the raw event never reach the page.
 */

const { contextBridge, ipcRenderer } = require("electron");

/** Subscribe to a main-to-renderer channel; the callback gets the payload only. */
const subscribe = (channel) => (cb) => {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

// main.cjs passes --wolfpack-single-mac when the app runs its own runtime (work-wolfpack-TdmbaV4): the console hides multi-machine UI.
const api = {
  platform: process.platform,
  singleMac: process.argv.includes("--wolfpack-single-mac"),
  expandWindow: () => ipcRenderer.send("wolfpack:expand-window"),
  onZoom: subscribe("wolfpack:zoom"),
  getZoom: () => ipcRenderer.invoke("wolfpack:zoom:get"),
  onUpdateStatus: subscribe("wolfpack:update-status"),
  installUpdate: () => ipcRenderer.send("wolfpack:update-install"),
  // The last updater step (or null), so a window opened mid-download is not blank.
  getUpdateState: () => ipcRenderer.invoke("wolfpack:update-state"),
  // Check now (Pack > Machines, single-Mac): main shows its own "up to date" / "couldn't check" dialog and answers { ok }.
  checkForUpdates: () => ipcRenderer.invoke("wolfpack:update-check"),
  notify: (n) => ipcRenderer.send("wolfpack:notify", n),
  onNavigate: subscribe("wolfpack:navigate"),
};

// Settings > Data and support (work-wolfpack-B97I0Gv): only when the app runs its own runtime. The key goes in, never comes back: the page learns { ok } or an error.
if (api.singleMac && !process.argv.includes("--wolfpack-setup")) {
  const call = (name, arg) => ipcRenderer.invoke(`wolfpack:app:${name}`, arg);
  api.app = {
    folders: () => call("folders"),
    showFolder: (name) => call("show-folder", name), // "state" | "wolves" | "logs"
    loginItem: { get: () => call("login-item"), set: (on) => call("set-login-item", on === true) },
    changeKey: (key) => call("change-key", key),
    copyDiagnostics: () => call("copy-diagnostics"),
    reset: () => call("reset"),
    updateChannel: {
      get: () => call("update-channel"),
      set: (c) => call("set-update-channel", c), // "stable" | "main"
      checkMain: () => call("check-main"),
    },
    checkForUpdates: () => ipcRenderer.invoke("wolfpack:update-check"),
    onUpdateStatus: api.onUpdateStatus,
    installUpdate: api.installUpdate,
    getUpdateState: api.getUpdateState,
    resetAppUi: () => call("reset-app-ui"), // This device > Reset app: stops the wolves first, then moves Chromium caches only
  };
}

// Remote mode (main.cjs passes --wolfpack-remote; the window shows another machine's console): only the app's own update calls, so the console can show
// "This app" beside that machine's rows (work-wolfpack-byIU7oz). Folders, key, reset and the rest stay local-only.
if (process.argv.includes("--wolfpack-remote") && !api.app) {
  api.app = {
    remote: true,
    updateChannel: { get: () => ipcRenderer.invoke("wolfpack:app:update-channel") }, // answers { available:false, note } in remote mode
    checkForUpdates: () => ipcRenderer.invoke("wolfpack:update-check"),
    onUpdateStatus: api.onUpdateStatus,
    installUpdate: api.installUpdate,
    getUpdateState: api.getUpdateState,
  };
}

// The setup wizard window only (main.cjs passes --wolfpack-setup); the console never sees it.
if (process.argv.includes("--wolfpack-setup")) {
  api.setup = {
    info: () => ipcRenderer.invoke("wolfpack:setup:info"),
    suggestedName: () => ipcRenderer.invoke("wolfpack:setup:name"),
    checkKey: (key) => ipcRenderer.invoke("wolfpack:setup:check-key", key),
    openExternal: (url) => ipcRenderer.invoke("wolfpack:setup:open-external", url),
    finish: (answers) => ipcRenderer.invoke("wolfpack:setup:finish", answers),
  };
}

contextBridge.exposeInMainWorld("wolfpack", api);
