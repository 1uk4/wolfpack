/**
 * Read-only investigator account (`wolfpack machine ro-setup`): the remote setup script, the forced-command wrapper,
 * the ssh config block and the config writer. Pure text builders plus an atomic config writer; nothing here connects to a host.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const RO_USER = "wolfpack-ro";
const WRAPPER = "/usr/local/sbin/wolfpack-ro-cmd";
const PUBKEY = /^ssh-ed25519 [A-Za-z0-9+/=]+( [A-Za-z0-9._@-]+)?$/;

/** The allowlist of the forced command, as data. Everything the account can run comes from here. */
const UNIT_RE = String.raw`^(wolfd@[a-z0-9-]+|workerd(@[a-z0-9-]+)?|hubd|wolfpack-[a-z0-9-]+)(\.service|\.timer)?$`;
const LIST_PATTERNS = ["wolfd@*", "workerd*", "hubd*", "wolfpack-*"];
// Install roots as the auto-updater uses them (scripts/auto-update.mjs sfoUnits). status.json comes first: its units.*.current is the running version.
// wolfd has one root per wolf (/home/wolf-<name>/release), so it is covered by status.json only (no user-supplied or globbed paths).
const VERSION_FILES = [
  "/var/lib/wolfpack-auto-update/status.json",
  "/opt/wolfpack-hubd/current/VERSION",
  "/opt/wolfpack-workerd-wolves/current/VERSION",
  "/opt/wolfpack-console/current/VERSION",
];
const MAX_LINES = 5000;
const DEFAULT_LINES = 200;
const PS_USERS = "hubd|workerd|wolf-[a-z0-9-]+|wolfpack[a-z0-9-]*";
const WRAPPER_PATH = "/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin";

/** POSIX sh text of the forced command. `testPath` is a test seam: the PATH the wrapper runs with (the default is the real one; tests pass a stub dir). */
export function roWrapperScript(testPath: string = WRAPPER_PATH): string {
  const lists = LIST_PATTERNS.map((p) => `'${p}'`).join(" ");
  return String.raw`#!/bin/sh
# wolfpack-ro forced command (written by 'wolfpack machine ro-setup'; do not edit by hand).
# The wolfpack-ro key is restricted (no pty, forwarding, agent, X11) and can only run this file.
# CAN:    status [unit], logs <unit> [N<=${MAX_LINES}], versions, health  (fixed commands, fixed flags, units matched by an allowlist regex)
# CANNOT: run any other command, read any other file, use a shell, sudo, ACLs or write anything. The command line is
#         split on whitespace and never evaluated.
# KEY:    one ro key per host; re-running 'machine ro-setup' from another machine replaces it.
# NOTE:   journal output of wolfpack units is readable through 'logs', so those services must not log secrets.
PATH='${testPath}'
export PATH
usage() { echo "usage: status [unit] | logs <unit> [N] | versions | health" >&2; exit 2; }
unit_ok() { printf '%s\n' "$1" | grep -Eq '${UNIT_RE}'; }
set -f
IFS='
	 '
set -- $SSH_ORIGINAL_COMMAND
cmd=$1
[ $# -ge 1 ] || usage
shift
case "$cmd" in
  status)
    [ $# -le 1 ] || usage
    [ $# -eq 0 ] || unit_ok "$1" || usage
    systemctl --no-pager list-units ${lists}
    [ $# -eq 0 ] || systemctl --no-pager show -p Id,ActiveState,SubState,MainPID,ExecMainStartTimestamp,NRestarts "$1"
    ;;
  logs)
    [ $# -ge 1 ] && [ $# -le 2 ] || usage
    unit_ok "$1" || usage
    n=$2
    [ -n "$n" ] || n=${DEFAULT_LINES}
    case "$n" in ''|*[!0-9]*|${"?".repeat(String(MAX_LINES).length + 1)}*) usage ;; esac
    [ "$n" -le ${MAX_LINES} ] || usage
    exec journalctl --no-pager -u "$1" -n "$n"
    ;;
  versions)
    [ $# -eq 0 ] || usage
    for f in ${VERSION_FILES.join(" ")}; do
      echo "== $f"
      cat "$f" 2>/dev/null || echo missing
    done
    ;;
  health)
    [ $# -eq 0 ] || usage
    uptime
    df -h
    free -m
    ps -eo user:32=,comm= | grep -E '^(${PS_USERS}) '
    ;;
  *) usage ;;
esac
`;
}

/**
 * Idempotent root script: the wrapper, the user (locked for passwords, key login only) and one restricted authorized_keys line.
 * No sudo, no ACLs, no groups beyond systemd-journal (journalctl in the wrapper needs it).
 */
export function roRemoteScript(pubKey: string): string {
  if (!PUBKEY.test(pubKey)) throw new Error("not an ed25519 public key line");
  const line = `restrict,command="${WRAPPER}" ${pubKey}`;
  return `set -eu
[ "$(id -u)" = 0 ] || { echo "ro-setup must run as root" >&2; exit 1; }
U=${RO_USER}
T=$(mktemp)
trap 'rm -f "$T"' EXIT
install -d -m 0755 /usr/local/sbin
cat > "$T" <<'WOLFPACK_RO_WRAPPER_EOF'
${roWrapperScript()}WOLFPACK_RO_WRAPPER_EOF
install -o root -g root -m 0755 "$T" ${WRAPPER}
# The shell must be a real one: sshd runs the forced command through it (nologin would refuse it).
id "$U" >/dev/null 2>&1 || useradd --create-home --shell /bin/sh --user-group "$U"
usermod -s /bin/sh "$U"
usermod -p '*' "$U"
if getent group systemd-journal >/dev/null; then id -nG "$U" | tr ' ' '\\n' | grep -qx systemd-journal || usermod -aG systemd-journal "$U"; fi
H=$(getent passwd "$U" | cut -d: -f6)
# sshd StrictModes: root owns .ssh and the key file; the account can read its key (group) but never change it.
install -d -m 0755 -o root -g root "$H/.ssh"
# One ro key per host: re-running from another machine replaces it. The file holds exactly this line, so an older unrestricted key cannot survive a re-run.
printf '%s\\n' '${line}' > "$H/.ssh/authorized_keys.new"
chown "root:$U" "$H/.ssh/authorized_keys.new"; chmod 0640 "$H/.ssh/authorized_keys.new"
mv "$H/.ssh/authorized_keys.new" "$H/.ssh/authorized_keys"
echo "ro-setup done: $U"
`;
}

/** The ssh host part of an ssh target (`user@host` or `host`). */
export const targetHost = (target: string): string => target.replace(/^.*@/, "");

export function roConfigBlock(alias: string, hostName: string, keyPath: string): string {
  return `Host ${alias}-ro\n  HostName ${hostName}\n  User ${RO_USER}\n  IdentityFile ${keyPath}\n  IdentitiesOnly yes\n  BatchMode yes\n`;
}

export const roOpsLine = (alias: string): string =>
  `ssh ${alias}-ro logs wolfd@<name> 200   # read-only investigator access (${RO_USER}); also: status [unit], versions, health`;

/** Key file, wolfpack ssh config and the user's own ssh config, under the given home. */
export function roPaths(home: string, alias: string) {
  return { key: join(home, ".wolfpack", "keys", `${alias}-ro`), config: join(home, ".wolfpack", "ssh", "config"), userConfig: join(home, ".ssh", "config") };
}

/** Temp file plus rename in the same dir; an existing file keeps its mode. */
function writeAtomic(file: string, text: string, defaultMode: number): void {
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : defaultMode;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
}

/** Writes the Host block (replacing an older one of the same alias) to the wolfpack ssh config and adds the quoted Include to the user's ssh config once, after a one-time backup. */
export function writeRoConfig(home: string, alias: string, block: string): void {
  const p = roPaths(home, alias);
  const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
  const cur = read(p.config)
    .split(/\n(?=Host )/)
    .filter((b) => b.trim() && !b.startsWith(`Host ${alias}-ro\n`))
    .map((b) => b.trimEnd() + "\n");
  writeAtomic(p.config, [...cur, block].join("\n"), 0o600);
  const inc = `Include "${p.config}"`;
  // A symlinked ~/.ssh/config stays a symlink: write next to the real file.
  const real = existsSync(p.userConfig) ? realpathSync(p.userConfig) : p.userConfig;
  const user = read(real);
  if (user.split("\n").some((l) => l.trim() === inc)) return;
  const bak = join(dirname(p.userConfig), "config.wolfpack.bak");
  if (existsSync(real) && !existsSync(bak)) copyFileSync(real, bak);
  writeAtomic(real, `${inc}\n${user}`, 0o600);
}
