import type { PushFiles } from "../../ports/push-files.js";
import type { WolfAnswer } from "./needs-you.js";

const NAME = "cards.json";
const MAX_CHARS = 4 * 1024 * 1024;

function parse(text: string): Map<string, WolfAnswer> | undefined {
  try {
    const v = JSON.parse(text) as { v?: unknown; wolves?: unknown } | null;
    if (v?.v !== 1 || typeof v.wolves !== "object" || !v.wolves) return undefined;
    const rows = Object.entries(v.wolves as Record<string, Partial<WolfAnswer> | null>);
    return new Map(rows.flatMap(([name, a]) => (Array.isArray(a?.cards) && Array.isArray(a.threads) ? [[name, a as WolfAnswer]] : [])));
  } catch {
    return undefined;
  }
}

export function createNeedsYouStore(files: PushFiles, log: (m: string) => void) {
  let off = false;
  let written: string | undefined;
  let next: string | undefined;
  let writing: Promise<void> | undefined;
  let full = false;

  async function load(): Promise<Map<string, WolfAnswer>> {
    try {
      const text = await files.read(NAME);
      if (text === undefined) return new Map();
      const wolves = parse(text);
      if (wolves) {
        written = text;
        return wolves;
      }
      await files.setAside(NAME);
      log(`hubd: needs-you/${NAME} is corrupt or from a newer version; kept aside, starting empty`);
    } catch {
      off = true;
      log(`hubd: needs-you/${NAME} cannot be used; offline items are not kept over the next restart`);
    }
    return new Map();
  }
  const loaded = load();

  async function drain(): Promise<void> {
    while (!off && next !== undefined && next !== written) {
      const text = next;
      try {
        await files.write(NAME, text);
        written = text;
      } catch {
        log("hubd: could not save the needs-you cards");
        break;
      }
    }
    writing = undefined;
  }

  return {
    loaded,
    save(wolves: [name: string, json: string][]): void {
      let size = 0;
      const rows: string[] = [];
      for (const [name, json] of [...wolves].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (size + json.length <= MAX_CHARS) {
          size += json.length;
          rows.push(`${JSON.stringify(name)}:${json}`);
        } else if (!full) {
          full = true;
          log(`hubd: needs-you/${NAME} is full; some wolves' items are not kept over a restart`);
        }
      }
      next = `{"v":1,"wolves":{${rows.join(",")}}}`;
      if (next !== written) writing ??= loaded.then(drain);
    },
    flush: (): Promise<void> => writing ?? Promise.resolve(),
  };
}
export type NeedsYouStore = ReturnType<typeof createNeedsYouStore>;
