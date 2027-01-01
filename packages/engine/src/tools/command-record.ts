import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machineId } from "@wolfpack/usage";

export const RECORD_HOOK = "hook.sh";
const HOOK = `if [ -n "\${WOLFPACK_CMD_RECORD-}" ]; then
  case \${BASH_EXECUTION_STRING-} in *WOLFPACK_KEEP=* | *WOLFPACK_KEEP_TREE=*) _wp_keep=keep ;; *) _wp_keep=- ;; esac
  { echo "$$ \${WOLFPACK_WOLFD-} \${WOLFPACK_CMD-} $_wp_keep \${WOLFPACK_CMD_HOST-}" >"$WOLFPACK_CMD_RECORD"; } 2>/dev/null
  unset _wp_keep
fi
_wp_env=\${WOLFPACK_BASH_ENV-}
unset BASH_ENV WOLFPACK_CMD_RECORD WOLFPACK_BASH_ENV
if [ -n "$_wp_env" ]; then
  export BASH_ENV="$_wp_env"
  eval "IFS= read -r _wp_env <<_WP_END_
$_wp_env
_WP_END_"
  case $_wp_env in */*) ;; *) _wp_env=./$_wp_env ;; esac
  [ -f "$_wp_env" ] && . "$_wp_env"
fi
unset _wp_env
`;

export function recordHost(): string {
  return machineId().replace(/\s+/g, "_");
}

let dir: string | undefined;

export function recordCommandsIn(at: string): void {
  try {
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, RECORD_HOOK), HOOK);
    dir = at;
  } catch (e) {
    console.warn(`[wolfd] cannot record running commands: ${String(e)}`);
  }
}

export function recordEnv(env: Record<string, string | undefined>, cmdId: string): void {
  if (!dir) return;
  const hook = join(dir, RECORD_HOOK).replace(/[\\$`]/g, "\\$&");
  const own = env.BASH_ENV ?? process.env.BASH_ENV;
  if (own && own !== hook) env.WOLFPACK_BASH_ENV = own;
  env.BASH_ENV = hook;
  env.WOLFPACK_CMD_RECORD = join(dir, cmdId);
  env.WOLFPACK_CMD_HOST = recordHost();
}

export function forgetCommand(cmdId: string): void {
  if (dir) rmSync(join(dir, cmdId), { force: true });
}
