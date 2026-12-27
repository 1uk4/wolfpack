"use strict";

/** Pure window policy for main.cjs: BrowserWindow options, the permission allowlist and the zoom ladder. No Electron. */

const BACKGROUND = "#141414";
const ZOOM_STEPS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const ALLOWED_PERMISSIONS = new Set(["media", "clipboard-sanitized-write", "local-fonts"]);

/** The one secure-prefs helper: every window is sandboxed, isolated and node-free. */
function secureWebPreferences(preload, additionalArguments = []) {
  return { contextIsolation: true, sandbox: true, nodeIntegration: false, preload, additionalArguments };
}

/** Options for the first-run setup window. */
function wizardWindowOptions({ platform, title, preload }) {
  return {
    width: 560,
    height: 680,
    title,
    backgroundColor: "#0f141a",
    ...(platform === "darwin" ? { titleBarStyle: "hiddenInset" } : {}),
    webPreferences: secureWebPreferences(preload, ["--wolfpack-setup"]),
  };
}

/** Only web and mail links may leave the app for the system handler; any other scheme, or text that is no URL, is blocked. */
function externalUrlAllowed(target) {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(target).protocol);
  } catch {
    return false;
  }
}

/** Options for the console window. `args` mode: single-mac when a supervisor runs, remote in remote mode, else none. */
function consoleWindowOptions({ platform, title, preload, hasSupervisor, remote }) {
  const chrome =
    platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 22.5 } }
      : { titleBarStyle: "hidden", titleBarOverlay: { color: BACKGROUND, symbolColor: "#e5e5e5" }, autoHideMenuBar: true };
  return {
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 600,
    title,
    backgroundColor: BACKGROUND,
    show: false,
    ...chrome,
    webPreferences: secureWebPreferences(preload, hasSupervisor ? ["--wolfpack-single-mac"] : remote ? ["--wolfpack-remote"] : []),
  };
}

/** Grant only the app's own origin, and only the listed permissions. */
function permissionAllowed(permission, requestingUrl, appUrl) {
  if (!requestingUrl || !ALLOWED_PERMISSIONS.has(permission)) return false;
  try {
    return new URL(requestingUrl).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

const clampZoom = (f) => Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], Math.max(ZOOM_STEPS[0], f));

/** The next ladder step from `current`: dir 1 goes up, -1 down; stops at the ends. */
function zoomStep(current, dir) {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((s) => s < current - 0.001) ?? ZOOM_STEPS[0];
}

module.exports = { consoleWindowOptions, wizardWindowOptions, secureWebPreferences, externalUrlAllowed, permissionAllowed, zoomStep, clampZoom, ZOOM_STEPS };
