/**
 * `wolfpack hub service install|start|stop|status|logs|uninstall`: run the hub as a per-user service.
 * macOS: a launchd agent. Linux: a systemd user unit. Both run `<node> <installed wolfpack bin> hub serve ...`;
 * nothing points into a repo checkout. Every side effect goes through ServiceDeps so tests use fakes.
 */
import path from "node:path";
import { UsageError } from "../cli/parse.js";

export interface ServiceDeps {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  /** Absolute path of the node binary that runs the service. */
  nodePath: string;
  /** Absolute path of the installed wolfpack entry script. */
  binPath: string;
  exec: (cmd: string, args: string[]) => { status: number; stdout: string };
  fs: { mkdirp: (path: string) => void; write: (path: string, content: string) => void; remove: (path: string) => void; exists: (path: string) => boolean };
}

/** localLedgerDir / localMachine make the hub all-local: GET /v1/usage also reads this machine's own ledger (HUBD_LOCAL_LEDGER_DIR, HUBD_LOCAL_MACHINE). */
interface ServiceSpec {
  dataDir: string;
  port: number;
  localLedgerDir?: string;
  localMachine?: string;
}
const localEnv = (spec: ServiceSpec): [string, string][] => [
  ...(spec.localLedgerDir ? [["HUBD_LOCAL_LEDGER_DIR", spec.localLedgerDir] as [string, string]] : []),
  ...(spec.localMachine ? [["HUBD_LOCAL_MACHINE", spec.localMachine] as [string, string]] : []),
];
type ServiceState = "running" | "stopped";

export interface ServiceBackend {
  name: "launchd" | "systemd";
  /** Write the definition and register it (starts at login; `start` runs it now). */
  install(spec: ServiceSpec): void;
  start(): void;
  stop(): void;
  status(): ServiceState;
  /** The command that shows (and with `follow` streams) the log. */
  logs(lines: number, follow: boolean): { cmd: string; args: string[] };
  uninstall(): void;
}

const LAUNCHD_LABEL = "com.wolfpack.hub";
const SYSTEMD_UNIT = "wolfpack-hub.service";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** One systemd ExecStart word: double-quoted, `\` and `"` escaped, and `%`/`$` doubled (specifier and variable expansion). */
const systemdWord = (s: string): string => {
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new UsageError("a service setting contains a control character; remove it");
  return systemdQuote(s);
};
const systemdQuote = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
const serveArgs = (d: ServiceDeps, spec: ServiceSpec): string[] => [
  d.nodePath,
  d.binPath,
  "hub",
  "serve",
  "--data-dir",
  spec.dataDir,
  "--port",
  String(spec.port),
];

function launchd(d: ServiceDeps): ServiceBackend {
  const plist = `${d.home}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`;
  const log = `${d.home}/Library/Logs/wolfpack/hub.log`;
  const domain = `gui/${d.uid}`;
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const loaded = () => d.exec("launchctl", ["print", target]).status === 0;
  return {
    name: "launchd",
    install(spec) {
      d.fs.mkdirp(path.posix.dirname(log)); // launchd does not create the log directory
      const items = serveArgs(d, spec)
        .map((s) => `\t\t<string>${esc(s)}</string>\n`)
        .join("");
      d.fs.write(
        plist,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${LAUNCHD_LABEL}</string>
\t<key>ProgramArguments</key>
\t<array>
${items}\t</array>
\t<key>EnvironmentVariables</key>
\t<dict>
\t\t<key>HOME</key>
\t\t<string>${esc(d.home)}</string>
${localEnv(spec)
  .map(([k, v]) => `\t\t<key>${k}</key>\n\t\t<string>${esc(v)}</string>\n`)
  .join("")}\t\t<key>PATH</key>
\t\t<string>${esc(d.nodePath.replace(/\/[^/]*$/, ""))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
\t</dict>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>15</integer>
\t<key>StandardOutPath</key>
\t<string>${esc(log)}</string>
\t<key>StandardErrorPath</key>
\t<string>${esc(log)}</string>
</dict>
</plist>
`,
      );
      if (loaded()) d.exec("launchctl", ["bootout", target]); // reload so the new plist takes effect
      d.exec("launchctl", ["bootstrap", domain, plist]);
    },
    start() {
      if (!d.fs.exists(plist)) throw new Error("hub service is not installed: run `wolfpack hub service install`");
      if (loaded()) d.exec("launchctl", ["kickstart", target]);
      else d.exec("launchctl", ["bootstrap", domain, plist]);
    },
    stop() {
      d.exec("launchctl", ["bootout", target]);
    },
    status() {
      const r = d.exec("launchctl", ["print", target]);
      return r.status === 0 && /state = running/.test(r.stdout) ? "running" : "stopped";
    },
    logs: (lines, follow) => ({ cmd: "tail", args: ["-n", String(lines), ...(follow ? ["-f"] : []), log] }),
    uninstall() {
      d.exec("launchctl", ["bootout", target]);
      d.fs.remove(plist);
    },
  };
}

function systemd(d: ServiceDeps): ServiceBackend {
  const unitPath = `${d.home}/.config/systemd/user/${SYSTEMD_UNIT}`;
  const ctl = (...a: string[]) => d.exec("systemctl", ["--user", ...a]);
  return {
    name: "systemd",
    install(spec) {
      d.fs.write(
        unitPath,
        `[Unit]
Description=Wolfpack hub
After=network-online.target

[Service]
${localEnv(spec)
  .map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}\n`)
  .join("")}ExecStart=${serveArgs(d, spec).map(systemdWord).join(" ")}
Restart=always
RestartSec=15

[Install]
WantedBy=default.target
`,
      );
      ctl("daemon-reload");
      ctl("enable", SYSTEMD_UNIT);
    },
    start() {
      if (!d.fs.exists(unitPath)) throw new Error("hub service is not installed: run `wolfpack hub service install`");
      ctl("start", SYSTEMD_UNIT);
    },
    stop() {
      ctl("stop", SYSTEMD_UNIT);
    },
    status: () => (ctl("is-active", "--quiet", SYSTEMD_UNIT).status === 0 ? "running" : "stopped"),
    logs: (lines, follow) => ({ cmd: "journalctl", args: ["--user", "-u", SYSTEMD_UNIT, "-n", String(lines), ...(follow ? ["-f"] : [])] }),
    uninstall() {
      ctl("disable", "--now", SYSTEMD_UNIT);
      d.fs.remove(unitPath);
      ctl("daemon-reload");
    },
  };
}

export function hubServiceBackend(d: ServiceDeps): ServiceBackend {
  if (d.platform === "darwin") return launchd(d);
  if (d.platform === "linux") return systemd(d);
  throw new Error(`hub service is supported on macOS and Linux, not ${d.platform}`);
}
