import { dirname } from "node:path";
import { LimitsPostBodySchema, type LimitReading, type LimitsPostBody, type LimitsView } from "@wolfpack/protocol";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { mergeLimits } from "./limits-merge.js";

const MAX_ACCOUNTS = 200;

interface LimitsFile {
  v: 1;
  nextId: number;
  accounts: [string, number][];
  machines: Record<string, LimitReading[]>;
}
const empty = (): LimitsFile => ({ v: 1, nextId: 1, accounts: [], machines: {} });
function parse(raw: string): LimitsFile {
  const file = JSON.parse(raw) as LimitsFile;
  if (file?.v !== 1 || !Number.isInteger(file.nextId) || !Array.isArray(file.accounts)) throw new Error("malformed limits file");
  for (const [machine, readings] of Object.entries(file.machines)) LimitsPostBodySchema.parse({ machine, readings });
  return file;
}
const accountId = (provider: string, account: string | undefined): string => JSON.stringify([provider, account ?? null]);

export function createLimitsStore(
  file: string,
  deps: { text?: TextFilePort; /** The pack's machines; undefined when unknown, then none is left out. */ machines?: () => Promise<string[] | undefined> } = {},
) {
  const text = deps.text ?? createTextFilePort();
  let chain: Promise<unknown> = Promise.resolve();

  async function load(): Promise<LimitsFile> {
    try {
      const raw = await text.read(file);
      return raw === undefined ? empty() : parse(raw);
    } catch (e) {
      console.error(`hubd: limits file unreadable, ignored: ${(e as Error).message}`);
      return empty();
    }
  }

  return {
    post({ machine, readings }: LimitsPostBody, now: number): Promise<{ readings: number }> {
      const next = chain.then(async () => {
        const state = await load();
        const clamped: LimitReading[] = readings.map((r) => (Date.parse(r.readAt) > now ? { ...r, readAt: new Date(now).toISOString() } : r));
        const accounts = new Map(state.accounts);
        for (const r of clamped) {
          const id = accountId(r.provider, r.account);
          if (r.status === "ok" && !accounts.has(id)) accounts.set(id, state.nextId++);
        }
        state.accounts = [...accounts].slice(-MAX_ACCOUNTS);
        state.machines = { ...state.machines, [machine]: clamped };
        await text.ensureDir(dirname(file));
        await text.writeAtomic(file, JSON.stringify(state));
        return { readings: readings.length };
      });
      chain = next.catch(() => undefined);
      return next;
    },

    async view(now: number): Promise<LimitsView> {
      const state = await load();
      const accounts = new Map(state.accounts);
      const inPack = await deps.machines?.().catch((e: Error) => void console.error(`hubd: pack unreadable, keeping every machine's limits: ${e.message}`));
      const entries = mergeLimits(
        Object.entries(state.machines).flatMap(([machine, readings]) => (!inPack || inPack.includes(machine) ? readings : [])),
        (provider, account, status) => `${provider}#${status === "ok" ? accounts.get(accountId(provider, account)) : "unavailable"}`,
        now,
      );
      return { entries };
    },
  };
}
