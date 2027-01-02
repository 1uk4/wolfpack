"use strict";

/**
 * Wolfpack Console: the Electron shell.
 *
 *   IS:  a thin launcher and security guard. It starts the app's own hubd + workerd
 *        + wolfd (supervisor.cjs); hubd serves the static console export
 *        (resources/console, HUBD_STATIC_DIR) and the window loads it and pairs.
 *   NOT: a host for any app logic, and no Next server runs here any more.
 *
 * Modes: local (default, own runtime, menu-bar app), remote (WOLFPACK_CONSOLE_URL or
 * console.json: show another machine's console), dev (WOLFPACK_DEV_URL: load that URL,
 * start nothing). State lives under userData or WOLFPACK_APP_HOME, never in the bundle.
 * Provider keys live in keys.env (key-file.cjs), which the console and workerd share.
 */

const { app, BrowserWindow, Menu, Notification, Tray, nativeImage, ipcMain, shell, dialog, clipboard } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createNeedsYouNotifier } = require("./notify.cjs");
const { resolveConsoleTarget, errorPageHtml, pairUrl } = require("./remote.cjs");
const { createSupervisor } = require("./supervisor.cjs");
const { KEYS_FILE } = require("./key-file.cjs"); // the console reads/writes the same keys.env workerd does (Pack → Keys)
const { shouldCurate, parseBatteryPercent } = require("./curator-gate.cjs");
const { updateCheckMessage } = require("./update-message.cjs");
const { resolveWolvesDir, needsSetup, readSetup, readWolfId, storedKey, checkKey, resolveFinishKey, runSetup, wolfIdFor } = require("./setup.cjs");
const { suggestedWolfName } = require("./wolf-name.cjs");
const { windowAllClosedAction, focusFirstWindow, createTray } = require("./tray.cjs");
const { createAppSettings } = require("./app-settings.cjs");
const { createUpdateChannel } = require("./update-channel.cjs");
const { wireUpdater, shouldCheckOnFocus, guardedCheck, fromAppOrigin, canInstall } = require("./update-events.cjs");
const { consoleWindowOptions, wizardWindowOptions, externalUrlAllowed, permissionAllowed, zoomStep, clampZoom } = require("./window-options.cjs");

// Same number as SIDEBAR_AUTOCLOSE in the console's sidebar.tsx: below this width the sidebar collapses.
const SIDEBAR_AUTOCLOSE = 928;
const PRODUCT_NAME = "Wolfpack Console";

// The name must be set before anything reads a path: Application Support/<name> is then exactly the product name,
// in dev and packaged alike (a packaged app would otherwise derive it from package.json).
app.setName(PRODUCT_NAME);

/** The static console export hubd serves (extraResources → Resources/console; in a dev checkout the build:static output). */
function consoleStaticDir() {
  return app.isPackaged ? path.join(process.resourcesPath, "console") : path.join(__dirname, "..", "..", "console", "static-shell", "out");
}

// Dev shell (WOLFPACK_DEV_URL) runs BESIDE the packaged app, not instead of it: it gets its own userData,
// and the path is changed before the single-instance lock (which is keyed on it).
if (process.env.WOLFPACK_DEV_URL) {
  app.setPath("userData", `${app.getPath("userData")}-dev`);
}

/** Append to <userData>/logs/main.log and stdout. A failing write (disk, broken pipe) is never allowed to throw. */
function log(line) {
  const stamp = new Date().toISOString();
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "main.log"), `[${stamp}] ${line}\n`);
  } catch {
    /* logging must not break the app */
  }
  try {
    console.log(`[wolfpack ${stamp}] ${line}`);
  } catch {
    /* stdout may be a closed pipe */
  }
}

// The GUI never dies to a stray exception or a broken stdout.
process.on("uncaughtException", (err) => {
  try {
    log(`uncaughtException: ${err?.stack ?? err}`);
  } catch {
    /* nothing left to do */
  }
});
try {
  process.stdout?.on?.("error", () => {});
} catch {
  /* no stdout */
}

// Logged before the lock so a boot that never reaches `ready` leaves a trace (startup-guard.cjs); a lost lock exits
// outright instead of a quit that may idle before `ready`.
log(`startup: ${PRODUCT_NAME} ${app.getVersion()} pid ${process.pid}`);
if (!app.requestSingleInstanceLock()) {
  log("startup: another instance holds the lock; exiting");
  app.exit(0); // the running instance's second-instance handler brings its window forward
} else {
  require("./startup-guard.cjs").readyWatchdog({ whenReady: app.whenReady(), ms: 20000, log, exit: (c) => app.exit(c) });
  app.on("second-instance", () => focusFirstWindow(BrowserWindow.getAllWindows()[0]));
  void app.whenReady().then(main);
}

let supervisor = null; // hubd + workerd + wolfd, this Mac only (supervisor.cjs)
let appRuntime = false; // true once the app runs its own services (menu-bar app); remote/dev modes stay false
let tray = null;
let updateDialogOpen = false; // the failed-update dialog is showing: nothing is running, so a quit just exits
let systemShutdown = false; // set by powerMonitor "shutdown": before-quit must not hold the quit

let chatWolf = "wolf"; // the wolf whose chat the window opens on (chosen in the setup wizard)
let wizardWindow = null; // the first-run setup window, closed once the main window is up
let wizardFinishing = false; // finish has started: closing the wizard window must not quit the app (set until the chat window exists)

/**
 * First launch (or a relaunch after an unfinished setup): show the setup wizard, prefilled with what was stored; resolve to the running
 * supervisor once the user finishes. No runtime service (hubd, workerd, wolfd) starts before the wizard finishes; only the console page host does. Once finish has begun, closing the window is fine: the chat
 * window opens when the runtime is ready (and a failure after that shows the start-error dialog).
 */
function runWizard(opts) {
  return new Promise((resolve, reject) => {
    const envKey = process.env.WOLFPACK_APP_API_KEY || ""; // dev/test override: skips the sign-in step
    const win = new BrowserWindow(wizardWindowOptions({ platform: process.platform, title: PRODUCT_NAME, preload: path.join(__dirname, "preload.cjs") }));
    wizardWindow = win;
    const wc = win.webContents;
    wc.on("will-navigate", (e) => e.preventDefault()); // the wizard page never goes anywhere else
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    let finishing = false;
    const ch = ["info", "name", "check-key", "open-external", "finish"].map((c) => `wolfpack:setup:${c}`);
    const cleanup = () => ch.forEach((c) => ipcMain.removeHandler(c));
    // Only the wizard window's own top frame, showing our setup page from disk, may call these.
    const fromWizard = (e) => {
      if (e.sender !== wc || e.senderFrame !== wc.mainFrame) return false;
      try {
        const u = new URL(e.senderFrame.url);
        return u.protocol === "file:" && u.pathname.endsWith("/setup/index.html");
      } catch {
        return false;
      }
    };
    ipcMain.handle("wolfpack:setup:info", (e) => {
      if (!fromWizard(e)) return null;
      const stored = readSetup(opts.stateDir);
      // The key never reaches the page: only whether one is saved.
      return {
        keyEnv: !!envKey,
        keySaved: !!storedKey(opts.stateDir),
        prefill: stored ? { wolfName: stored.wolfName, domains: stored.domains } : null,
      };
    });
    ipcMain.handle("wolfpack:setup:name", (e) => (fromWizard(e) ? suggestedWolfName() : ""));
    ipcMain.handle("wolfpack:setup:check-key", (e, key) =>
      fromWizard(e) ? checkKey(String(key ?? ""), { baseUrl: opts.modelBaseUrl }) : { ok: false, error: "Not allowed" },
    );
    ipcMain.handle("wolfpack:setup:open-external", (e, url) => {
      if (fromWizard(e) && url === "https://console.anthropic.com/settings/keys") void shell.openExternal(url);
    });
    ipcMain.handle("wolfpack:setup:finish", async (e, answers) => {
      if (!fromWizard(e) || finishing) return { ok: false, error: "Setup is already running." };
      finishing = true;
      wizardFinishing = true;
      const fail = (message) => {
        finishing = false;
        wizardFinishing = false;
        return { ok: false, error: message };
      };
      try {
        const k = await resolveFinishKey(answers, { envKey, stateDir: opts.stateDir, baseUrl: opts.modelBaseUrl });
        if (!k.ok) return fail(k.error);
        const sup = await runSetup({ ...answers, apiKey: k.key }, { ...opts, onCreate: (s) => (supervisor = s) });
        chatWolf = readWolfId(opts.stateDir);
        cleanup();
        resolve(sup);
        return { ok: true };
      } catch (err) {
        const failed = supervisor;
        supervisor = null;
        if (err?.stopped) {
          // Quit while starting: normal, quiet. startRuntime sees the same rejection.
          cleanup();
          reject(err);
          return { ok: false, error: "Cancelled." };
        }
        log(`setup failed: ${err?.stack ?? err}`);
        const message = String(err?.message ?? err).split("\n")[0];
        if (win.isDestroyed()) {
          // The user closed the wizard while it was starting: nobody to show the error to, so the start-error dialog does.
          await failed?.stop?.().catch(() => {}); // runSetup already stopped it; make sure
          cleanup();
          reject(new Error(message));
          return { ok: false, error: message };
        }
        return fail(message);
      }
    });
    win.on("closed", () => {
      if (wizardWindow === win) wizardWindow = null;
      if (finishing) return; // the chat window opens when the runtime is ready
      cleanup();
      reject(Object.assign(new Error("setup closed"), { stopped: true }));
      app.quit(); // closing the wizard before finishing quits: nothing was started
    });
    void win.loadFile(path.join(__dirname, "setup", "index.html"));
  });
}

/** The pack state dir (keys.env, setup.json, hub/): one place decides it. */
const appStateDir = () => process.env.WOLFPACK_APP_HOME || app.getPath("userData");

/** work-wolfpack-u6Z4dRY: back up, migrate, restore on failure (electron/migrate.cjs). On failure: plain-words dialog, then quit; throws {stopped} so no service starts. */
async function safeUpdate(stateDir, wolvesDir) {
  const { runUpdate } = require("./migrate.cjs");
  const r = await runUpdate({
    stateDir,
    wolvesDir,
    version: app.getVersion(),
    migrations: require("./migrations/index.cjs"),
    trash: (p) => shell.trashItem(p),
    log: (l) => log(l),
  });
  if (r.ok) return;
  log(`update failed (${r.stage}): ${r.error}`);
  const short = String(r.error).slice(0, 300);
  const message = r.restored
    ? "Wolfpack couldn't finish updating, so it put your data back the way it was."
    : r.stage === "backup"
      ? "Wolfpack couldn't finish updating, and nothing was changed."
      : "Wolfpack couldn't finish updating, and putting your data back also failed.";
  const detail = `${r.restored || r.stage === "backup" ? "Your wolves are safe. " : "Your data is in the backup folder. "}Please send this to whoever gave you the app:\n\n${short}`;
  log(`update dialog: ${message} ${detail.replace(/\n+/g, " ")}`);
  updateDialogOpen = true;
  let response;
  try {
    ({ response } = await dialog.showMessageBox({ type: "error", message, detail, buttons: ["Show backup folder", "Quit"], defaultId: 1, cancelId: 1 }));
  } finally {
    updateDialogOpen = false;
  }
  if (response === 0) await shell.openPath(r.backupDir);
  app.quit();
  const e = new Error("update failed");
  e.stopped = true;
  throw e;
}

/** An old install's wolf.yaml may still use `domains:` / `workspace:`, which wolfd refuses: rename them once (a no-op once renamed). */
function renameLegacyWolfYamls(wolvesDir) {
  const { renameLegacyWolfYamlKeys } = require("./work-access.cjs");
  let names = [];
  try {
    names = fs
      .readdirSync(wolvesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return; // no wolves folder yet
  }
  for (const name of names) {
    try {
      if (renameLegacyWolfYamlKeys(path.join(wolvesDir, name, "wolf.yaml"))) log(`wolf.yaml of ${name}: renamed domains:/workspace: to workspaces:/cwd:`);
    } catch (e) {
      log(`wolf.yaml of ${name}: could not rename its legacy keys: ${e.message}`);
    }
  }
}

/** Start the app's own runtime. State: WOLFPACK_APP_HOME (default userData); wolves: WOLFPACK_APP_WOLVES (default: the path setup recorded; ~/Wolves for an older install; ~/Wolves/local for a new one). Until setup.json says complete, the setup wizard runs (prefilled with the stored answers); WOLFPACK_APP_API_KEY skips its sign-in step. */
async function startRuntime() {
  // A dev run from the repo must not touch the owner's real folders: on a case-insensitive Mac the packaged default ~/Wolves IS the live ~/wolves.
  if (!app.isPackaged && !(process.env.WOLFPACK_APP_HOME && process.env.WOLFPACK_APP_WOLVES)) {
    throw new Error("Dev run: set both WOLFPACK_APP_HOME and WOLFPACK_APP_WOLVES to scratch folders (the defaults are the real app's userData and ~/Wolves).");
  }
  const stateDir = appStateDir();
  const wolvesDir = resolveWolvesDir({ stateDir, home: app.getPath("home"), env: process.env });
  await safeUpdate(stateDir, wolvesDir); // first launch after an update: back up, migrate, or put the data back and quit
  renameLegacyWolfYamls(wolvesDir);
  const runtimeDir = app.isPackaged ? path.join(process.resourcesPath, "runtime") : path.join(__dirname, "..", "runtime");
  const opts = {
    stateDir,
    wolvesDir,
    runtimeDir,
    staticDir: consoleStaticDir(), // hubd serves the static console here
    // The bundled nomic model (staged by dist); without model.onnx there the supervisor leaves KB curation off.
    embedModelDir: process.env.WOLFPACK_APP_EMBED_MODEL_DIR || path.join(runtimeDir, "embed-model"),
    nodeBin: process.execPath,
    // Same override the harness honours (https or loopback http only); tests point it at a fake server.
    modelBaseUrl: process.env.WOLFPACK_ANTHROPIC_BASE_URL || undefined,
    log: (l) => log(`runtime: ${l}`),
  };
  if (needsSetup(stateDir)) {
    await runWizard(opts); // sets `supervisor` and chatWolf; the runtime is already up when this returns
    log(`runtime up: workerd ${supervisor.urls.workerd} hubd ${supervisor.urls.hubd}`);
    startCurationGate(supervisor);
    return;
  }
  chatWolf = readWolfId(stateDir);
  supervisor = createSupervisor({ ...opts, wolfName: chatWolf, domains: readSetup(stateDir)?.domains });
  await supervisor.start();
  log(`runtime up: workerd ${supervisor.urls.workerd} hubd ${supervisor.urls.hubd}`);
  startCurationGate(supervisor);
}

/**
 * KB curation gate (work-wolfpack-F16FFQL): once a minute, ask curator-gate.cjs whether a window may run (10 min idle, 60 min since the
 * last, not on battery below 30%). Battery percent comes from `pmset -g batt`, read only while on battery. Stops with the supervisor.
 */
let curationGateTimer = null;
function startCurationGate(sup) {
  if (curationGateTimer) clearInterval(curationGateTimer); // never more than one gate
  const { powerMonitor } = require("electron");
  const { execFile } = require("node:child_process");
  let lastRunAt = null;
  let busy = false;
  const percent = () =>
    new Promise((resolve) => execFile("/usr/bin/pmset", ["-g", "batt"], { timeout: 5000 }, (err, out) => resolve(err ? null : parseBatteryPercent(out))));
  const timer = (curationGateTimer = setInterval(async () => {
    if (busy || supervisor !== sup) return clearInterval(timer);
    busy = true;
    try {
      const onBattery = powerMonitor.isOnBatteryPower();
      const gate = { idleSeconds: powerMonitor.getSystemIdleTime(), onBattery, batteryPercent: onBattery ? await percent() : null, lastRunAt, now: Date.now() };
      if (!shouldCurate(gate)) return;
      lastRunAt = gate.now;
      const r = await sup.curate();
      log(`curation: ${r.line ?? `skipped (${r.skipped})`}`);
    } catch (e) {
      log(`curation: failed ${e?.message ?? e}`);
    } finally {
      busy = false;
    }
  }, 60_000));
  timer.unref();
}

let appUrl = ""; // the console address once main() has decided it
let landing = ""; // where a new window opens
let remoteUrl = ""; // remote console URL (remote mode)
let remoteTarget = false; // set in main(); remote mode adds the unreachable page

/** Apply a zoom factor (clamped to the ladder range) and tell the renderer, which publishes it as --wp-zoom. */
function applyZoom(win, factor) {
  if (!win || win.isDestroyed?.()) return;
  const f = clampZoom(factor);
  win.webContents.setZoomFactor(f);
  win.webContents.send("wolfpack:zoom", f);
}
const zoomBy = (win, dir) => win && applyZoom(win, zoomStep(win.webContents.getZoomFactor(), dir));

/** Hand a link to the system only when its scheme is web or mail; anything else is logged (scheme only) and dropped. */
function openExternalChecked(target) {
  if (externalUrlAllowed(target)) return void shell.openExternal(target);
  let scheme = "unparseable";
  try {
    scheme = new URL(target).protocol;
  } catch {
    /* keep the label */
  }
  log(`blocked external link (${scheme})`);
}

/** Open a console window on `landing`; `url` is the app address that pins navigation and permissions. */
function createWindow(url, landing = url) {
  const win = new BrowserWindow(
    consoleWindowOptions({
      platform: process.platform,
      title: PRODUCT_NAME,
      preload: path.join(__dirname, "preload.cjs"),
      hasSupervisor: !!supervisor,
      remote: remoteTarget,
    }),
  );
  win.once("ready-to-show", () => win.show());
  const wc = win.webContents;
  const appOrigin = new URL(url).origin;

  // Deny by default; only the app's own origin gets the few permissions the console uses.
  wc.session.setPermissionRequestHandler((_wc, permission, callback, details) => callback(permissionAllowed(permission, details?.requestingUrl, url)));
  wc.session.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
    permissionAllowed(permission, details?.requestingUrl ?? requestingOrigin, url),
  );

  // Navigation stays on the app origin; anything else opens in the system browser.
  wc.on("will-navigate", (event, target) => {
    if (remoteTarget && target.startsWith("wolfpack-retry:")) return;
    let same = false;
    try {
      same = new URL(target).origin === appOrigin;
    } catch {
      /* unparseable: treat as foreign */
    }
    if (!same) {
      event.preventDefault();
      openExternalChecked(target);
    }
  });
  wc.setWindowOpenHandler(({ url: target }) => {
    openExternalChecked(target);
    return { action: "deny" };
  });

  // Menu-bar app: a visible window brings the Dock icon back (it is hidden while no window is open).
  if (appRuntime && process.platform === "darwin") void app.dock?.show();
  void win.loadURL(landing);
  if (remoteTarget) {
    // Remote unreachable (Tailscale off…): swap the blank window for a local
    // static page. did-fail-load fires for the main frame only when errorCode
    // != -3 (aborted); sub-frame failures are ignored.
    wc.on("did-fail-load", (_e, code, _desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || failedUrl.startsWith("data:")) return;
      log(`remote unreachable (${code}): ${failedUrl.replace(/[?#].*$/, "")}`);
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(errorPageHtml(url))}`);
    });
    // The error page's Retry link (wolfpack-retry://) is intercepted: reload the remote.
    wc.on("will-navigate", (event, target) => {
      if (target.startsWith("wolfpack-retry:")) {
        event.preventDefault();
        void win.loadURL(url);
      }
    });
  }

  // The renderer's --wp-zoom must never go stale: push the factor after every load.
  wc.on("did-finish-load", () => wc.send("wolfpack:zoom", wc.getZoomFactor()));
  // Zoom keys, handled here so they work whatever the menu does.
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !(input.meta || input.control)) return;
    if (input.key === "=" || input.key === "+") zoomBy(win, 1);
    else if (input.key === "-") zoomBy(win, -1);
    else if (input.key === "0") applyZoom(win, 1);
    else return;
    event.preventDefault();
  });
  return win;
}

// Updates: a check 6 h apart, plus one on window focus when the last check is over an hour old.
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
let updateEvents = null; // wireUpdater handle: the last step, for windows opened mid-download
let lastUpdateCheckAt = null;
const updateCheckGuard = { busy: false };
let autoUpdater = null; // electron-updater, only in a packaged build
let updateChannel = null; // stable/main switch for the app's own updater (update-channel.cjs); local mode only

function broadcastUpdateStatus(status) {
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      w.webContents.send("wolfpack:update-status", status);
    } catch {
      /* a window that is going away */
    }
  }
}

/**
 * `manual`: a person asked (menu/tray or the console's Check now). `inline`: the console shows the answer itself, so no
 * native dialog: an app-modal dialog with no parent window blocks the whole app (renderer included) until it is dismissed.
 */
function checkForUpdates({ manual = false, inline = false } = {}) {
  if (!autoUpdater) return Promise.resolve({ ok: false, error: "Updates are off in this build" });
  // A check, a download or a staged update is already under way: do not start another.
  const step = updateEvents?.last()?.type;
  if (updateCheckGuard.busy || step === "checking" || step === "available" || step === "progress" || step === "downloaded")
    return Promise.resolve({ ok: true, note: "An update is already in progress." });
  lastUpdateCheckAt = Date.now();
  // Interval and focus checks are background: their failures (offline laptop) stay quiet in the sidebar.
  updateEvents?.setSource(manual ? "user" : "background");
  return guardedCheck(updateCheckGuard, () => autoUpdater.checkForUpdates())
    .then((result) => {
      if (!manual) return undefined;
      const version = result?.updateInfo?.version;
      const newer = version && version !== app.getVersion() ? version : null;
      if (!inline && !newer)
        dialog.showMessageBox({ type: "info", message: "You're up to date.", detail: `${PRODUCT_NAME} ${app.getVersion()} is the latest version.` });
      return { ok: true, ...(newer ? { note: `Downloading v${newer} in the background.` } : {}) };
    })
    .catch((err) => {
      log(`update check failed: ${err?.message ?? err}`);
      // One plain line for the person; the raw HttpError (URL, token hint, headers) stays in the log.
      const error = updateCheckMessage(err, app.getVersion());
      if (manual && !inline) dialog.showMessageBox({ type: "warning", message: "Couldn't check for updates.", detail: error });
      return { ok: false, error };
    });
}

/** Restart into the downloaded update. The runtime lives inside the bundle about to be replaced, so kill it synchronously first. */
function installUpdateNow() {
  updateEvents?.record({ type: "installing", at: Date.now() });
  try {
    supervisor?.killAllSync();
  } catch {
    /* best effort: the bundles' parent-pid watcher is the backstop */
  }
  try {
    autoUpdater.quitAndInstall();
  } catch (err) {
    log(`quitAndInstall failed: ${err?.message ?? err}`);
    updateEvents?.record({ type: "error", message: "Could not restart to install the update. Try again." });
  }
}

/** Load electron-updater (packaged builds only), pick the feed and start relaying its steps. */
function setupAutoUpdater() {
  if (!app.isPackaged) {
    log("auto-update: off (dev build)");
    return;
  }
  try {
    ({ autoUpdater } = require("electron-updater"));
  } catch (err) {
    log(`auto-update: electron-updater did not load: ${err?.message ?? err}`);
    autoUpdater = null;
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const feed = process.env.WOLFPACK_UPDATE_FEED || undefined;
  if (feed) {
    log(`auto-update: WOLFPACK_UPDATE_FEED override → ${feed}`);
    autoUpdater.setFeedURL({ provider: "generic", url: feed });
  }
  // The owner's stable/main choice (work-wolfpack-JIIInfm); WOLFPACK_UPDATE_FEED stays a full override of the feed.
  updateChannel = createUpdateChannel({ stateDir: appStateDir(), updater: autoUpdater, version: app.getVersion(), remote: remoteTarget, log });
  if (!feed) updateChannel.init();
  const say = (m) => log(`updater: ${m}`);
  autoUpdater.logger = { info: say, warn: say, error: say, debug: () => {} };
  updateEvents = wireUpdater(autoUpdater, broadcastUpdateStatus, log);
}

/** Application menu. The Edit roles are mandatory: without them Cmd+C/V/A do nothing in a window. */
function installMenu() {
  const focused = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: PRODUCT_NAME,
        submenu: [
          { role: "about" },
          { label: "Check for Updates…", click: () => void checkForUpdates({ manual: true }) },
          // Remote mode only: open hubd's pairing page (code input) on the console origin; it redirects to /pair#token=… (same origin).
          ...(remoteTarget
            ? [
                {
                  label: "Pair this app…",
                  click: () => {
                    const w = focused();
                    if (w) void w.loadURL(pairUrl(new URL(remoteUrl).origin));
                  },
                },
              ]
            : []),
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "Edit",
        submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
      },
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: () => applyZoom(focused(), 1) },
          { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => zoomBy(focused(), 1) },
          { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => zoomBy(focused(), -1) },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

async function main() {
  app.on("window-all-closed", () => {
    // App runtime: closing the window never quits; the wolves keep running and the menu-bar item stays. The Dock icon goes.
    if (wizardFinishing) return; // the setup wizard closed while the wolf starts: the chat window is about to open
    const action = windowAllClosedAction({ appRuntime, platform: process.platform });
    if (action === "hide") {
      if (process.platform === "darwin") app.dock?.hide();
    } else if (action === "quit") app.quit();
    // "stay": macOS convention outside app runtime, reactivated from the Dock.
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && landing) createWindow(appUrl, landing);
  });
  app.on("before-quit", (e) => {
    if (updateDialogOpen) return app.exit(0); // quit while the dialog is open: nothing was started, nothing to stop
    try {
      tray?.destroy();
    } catch {
      /* already gone */
    }
    tray = null;
    if (!supervisor) return;
    if (systemShutdown) return; // logout/shutdown: never hold it; the children were already sent SIGTERM and exit with the parent
    // Quit stops every child: hold the quit until SIGTERM/SIGKILL are done.
    // `supervisor` is nulled first, so the app.quit() below re-enters this handler, finds no supervisor and lets the quit through (the second-quit case).
    e.preventDefault();
    const s = supervisor;
    supervisor = null;
    s.stop().finally(() => app.quit());
  });
  process.on("SIGTERM", () => (updateDialogOpen ? app.exit(0) : app.quit())); // quit cleanly: before-quit stops the children
  // Logout/restart/shutdown must never wait on us: SIGTERM the children synchronously and do not preventDefault (Electron: only needed to delay the shutdown). The bundles' parent-pid watcher is the backstop. powerMonitor is unusable before ready, so it is read here.
  require("electron").powerMonitor.on("shutdown", () => {
    systemShutdown = true;
    try {
      supervisor?.killAllSync();
    } catch {
      /* best effort */
    }
  });

  // Dev mode: point at a running `next dev` server (WOLFPACK_DEV_URL), no runtime.
  // Remote mode (WOLFPACK_CONSOLE_URL / console.json consoleUrl, see remote.cjs):
  // no server spawn, no DATA_DIR/auth.json. WOLFPACK_DEV_URL takes precedence.
  const devUrl = process.env.WOLFPACK_DEV_URL;
  const target = devUrl ? { mode: "local" } : resolveConsoleTarget({ env: process.env, userDataDir: app.getPath("userData"), log });
  remoteTarget = target.mode === "remote";
  let landingUrl;
  if (remoteTarget) remoteUrl = target.url;
  let url = devUrl ?? (remoteTarget ? target.url : "");
  if (remoteTarget) {
    log(`remote mode: ${url} (from ${target.source})`);
  } else if (!devUrl) {
    log(`console static dir: ${consoleStaticDir()}`);
    try {
      await startRuntime();
    } catch (err) {
      // A quit while starting is a normal quit: no dialog.
      if (err?.stopped) {
        log("runtime start cancelled by quit");
        return;
      }
      // No blank window: say what failed, then quit (before-quit cleans up whatever did start).
      log(`runtime failed: ${err?.stack ?? err}`);
      dialog.showErrorBox("Wolfpack could not start", String(err?.message ?? err));
      app.quit();
      return;
    }
    // The console talks to the app's own workerd and hubd only (loopback), with its own console-kind hub token (a pack of one Mac).
    // A quit during startup nulls `supervisor` (before-quit): stop here instead of touching it.
    if (!supervisor) return;
    url = `${supervisor.urls.hubd}/`;
    let code;
    try {
      code = await supervisor.mintWindowCode();
    } catch (err) {
      if (err?.stopped) return;
      throw err;
    }
    if (!supervisor) return;
    landingUrl = `${url}#/pair?code=${encodeURIComponent(code)}`;
    log(`console up: ${url}`);
    appRuntime = true;
  } else {
    log(`dev mode: ${url}`);
  }
  // Menu and updater come up before the window so the status channel is live from first paint.
  installMenu();
  setupAutoUpdater();
  // App runtime: open on the chosen wolf's chat; every other mode opens the root exactly as before.
  landingUrl = landingUrl ?? url;
  landing = landingUrl;
  appUrl = url;

  // Every update IPC is for the console page itself (same origin the window loaded), never a foreign frame; install waits for a finished download.
  const fromApp = (e) => fromAppOrigin(e, url);
  ipcMain.on("wolfpack:update-install", (e) => {
    if (fromApp(e) && canInstall(updateEvents?.last())) installUpdateNow();
  });
  ipcMain.handle("wolfpack:update-state", (e) => (fromApp(e) ? (updateEvents?.last() ?? null) : null));
  ipcMain.handle("wolfpack:update-check", (e) => (fromApp(e) ? checkForUpdates({ manual: true, inline: true }) : { ok: false, error: "Not allowed" }));
  // Remote mode: the console's "This app" block asks why the channel switch is unavailable (local mode registers the full app:* set below).
  if (remoteTarget) {
    ipcMain.handle("wolfpack:app:update-channel", (e) => {
      if (!fromApp(e)) return { available: false, channel: "stable" };
      return updateChannel?.state() ?? { available: false, channel: "stable", note: "Updates are off in this build." };
    });
  }
  // Needs-you notifications: validation + delivery live in notify.cjs (tested without Electron).
  const notifyNeedsYou = createNeedsYouNotifier({ Notification, appOrigin: new URL(url).origin, log });
  ipcMain.on("wolfpack:notify", (event, n) => notifyNeedsYou(event, BrowserWindow.fromWebContents(event.sender), n));
  // The renderer can also ask for the current factor itself (mirrors "wolfpack:zoom" pushes).
  ipcMain.handle("wolfpack:zoom:get", (event) => BrowserWindow.fromWebContents(event.sender)?.webContents.getZoomFactor() ?? 1);
  // A narrow window grows to the sidebar's auto-close width, keeping its position and height.
  ipcMain.on("wolfpack:expand-window", (event) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    if (!w) return;
    const b = w.getBounds();
    if (b.width < SIDEBAR_AUTOCLOSE) w.setBounds({ x: b.x, y: b.y, width: SIDEBAR_AUTOCLOSE, height: b.height });
  });

  // Console Settings > Data and support (work-wolfpack-B97I0Gv): logic in app-settings.cjs; only the console window's own top frame on the app's own console origin may call.
  if (appRuntime && supervisor) {
    const stateDir = appStateDir();
    const settings = createAppSettings({
      stateDir,
      wolvesDir: resolveWolvesDir({ stateDir, home: app.getPath("home"), env: process.env }),
      getSup: () => supervisor,
      modelBaseUrl: process.env.WOLFPACK_ANTHROPIC_BASE_URL || undefined,
      version: app.getVersion(),
      sysVersion: `${process.getSystemVersion()}`,
      log,
      shell,
      clipboard,
      app,
      // The native second step for Reset and Change key: Cancel is the default, so Enter never confirms.
      confirm: async ({ message, detail, button }) => {
        const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => w !== wizardWindow);
        const r = await dialog.showMessageBox(parent ?? undefined, {
          type: "warning",
          message,
          detail,
          buttons: ["Cancel", button],
          defaultId: 0,
          cancelId: 0,
        });
        return r.response === 1;
      },
    });
    const origin = new URL(url).origin;
    const fromConsole = (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win === wizardWindow || e.senderFrame !== e.sender.mainFrame) return false;
      try {
        return new URL(e.senderFrame.url).origin === origin;
      } catch {
        return false;
      }
    };
    const on = (name, fn) => ipcMain.handle(`wolfpack:app:${name}`, (e, arg) => (fromConsole(e) ? fn(arg) : { ok: false, error: "Not allowed" }));
    on("folders", () => settings.folders());
    on("show-folder", (n) => settings.showFolder(String(n)));
    on("login-item", () => settings.loginItem());
    on("set-login-item", (v) => {
      const r = settings.setLoginItem(v === true);
      tray?.refresh();
      return r;
    });
    on("change-key", (k) => settings.changeKey(String(k ?? "")));
    on("copy-diagnostics", () => settings.copyDiagnostics());
    on("reset", () => settings.reset());
    on("reset-app-ui", () => settings.resetAppUi());
    // App updates channel (work-wolfpack-JIIInfm). Dev builds have no updater: the switch reports unavailable.
    const noUpdater = { available: false, channel: "stable", note: "Updates are off in this build." };
    on("update-channel", () => updateChannel?.state() ?? noUpdater);
    on("set-update-channel", (c) => updateChannel?.setChannel(String(c)) ?? { ok: false, error: noUpdater.note });
    on("check-main", () => updateChannel?.checkMain() ?? { ahead: null, upToDate: false, error: noUpdater.note });
    const sup = supervisor;
    tray = createTray({
      app,
      Tray,
      Menu,
      nativeImage,
      log,
      getStatus: () => (supervisor ? supervisor.status() : { running: false }),
      openWindow: () => {
        const w = BrowserWindow.getAllWindows()[0];
        if (!w) return createWindow(url, landingUrl);
        focusFirstWindow(w);
      },
      quit: () => app.quit(),
    });
    sup.onChange(() => tray?.refresh());
  }
  // Started at login: services run, no window (open it from the menu bar). macOS reports a login start through wasOpenedAtLogin; if it does not, the window simply opens (accepted limit).
  const startHidden = appRuntime && app.getLoginItemSettings().wasOpenedAtLogin;
  if (startHidden) {
    if (process.platform === "darwin") app.dock?.hide();
    log("started at login: no window");
  } else {
    createWindow(url, landingUrl);
    log(`window open: ${url}`);
  }
  wizardFinishing = false;
  // The setup wizard goes only after the chat window exists, so the last window never closes in between.
  if (wizardWindow) {
    const w = wizardWindow;
    wizardWindow = null;
    w.close();
  }
  // Check once the window exists, then on a timer and when a window regains focus.
  if (autoUpdater) {
    void checkForUpdates();
    setInterval(() => void checkForUpdates(), UPDATE_CHECK_INTERVAL_MS).unref();
    app.on("browser-window-focus", () => {
      if (shouldCheckOnFocus(lastUpdateCheckAt, Date.now())) void checkForUpdates();
    });
  }
}
