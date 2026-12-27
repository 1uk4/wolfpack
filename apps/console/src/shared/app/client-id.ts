// The `X-Wolfpack-Client` value of the static console (`name/semver`, design 06 §1). The version is the console package version, put in
// NEXT_PUBLIC_CONSOLE_VERSION by static-shell/next.config.ts at build time (the browser reads no package.json). A missing or non-semver
// value falls back to 0.0.0, so a bad build stamp never stops the shell from starting.
import { parseClientHeader } from "@wolfpack/protocol";

const NAME = "wolfpack-console";

export function consoleClientId(version?: string): string {
  let v = version;
  if (v === undefined) {
    try {
      v = process.env.NEXT_PUBLIC_CONSOLE_VERSION;
    } catch {
      v = undefined;
    }
  }
  const id = `${NAME}/${v ?? "0.0.0"}`;
  return parseClientHeader(id) ? id : `${NAME}/0.0.0`;
}
