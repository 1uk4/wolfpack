/**
 * SSH key options for ssh/scp/rsync calls
 */

/**
 * Key options for every ssh/scp/rsync call: use only the given key file and
 * never the local ssh-agent. A desktop agent (e.g. macOS keychain, 1Password)
 * can hold the same key yet refuse to sign non-interactively, which fails a
 * BatchMode call before the key file is ever tried.
 */
export function sshKeyArgs(key: string): string[] {
  return ["-i", key, "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none"];
}

/** sshKeyArgs as a shell fragment, for command strings. */
export function sshKeyFlags(key: string): string {
  return sshKeyArgs(key)
    .map((a) => (a === key ? JSON.stringify(key) : a))
    .join(" ");
}
