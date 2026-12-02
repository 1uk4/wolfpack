/**
 * The `X-Wolfpack-Client` value every SDK client built by the console sends (`name/semver`, design 06 §1).
 * The version is the console's own (stamped build, else package.json); a value the SDK would reject falls back to 0.0.0.
 */
import { parseClientHeader } from "@wolfpack/protocol";
import { consoleVersion } from "./pack/updates-api.ts";

function build(): string {
	let v: string | undefined;
	try {
		v = consoleVersion();
	} catch {
		v = undefined;
	}
	const id = `wolfpack-console/${v ?? "0.0.0"}`;
	return parseClientHeader(id) ? id : "wolfpack-console/0.0.0";
}

export const CONSOLE_CLIENT_ID = build();
