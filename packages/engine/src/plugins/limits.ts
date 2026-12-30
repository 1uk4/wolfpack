import { LimitReadingSchema, type LimitReading } from "@wolfpack/protocol";

const TIMEOUT_MS = 20_000;
const ABANDON_MS = 5 * 60_000;
const TIMEOUT = Symbol("timeout");

export type LimitsProvider = Pick<LimitReading, "provider" | "providerLabel">;

export interface LimitsHook {
  id: string;
  label: string;
  declared?: LimitsProvider;
  read: () => Promise<unknown>;
  running?: { since: number; result: Promise<unknown> };
}

export const limitsHooks = ((globalThis as any)[Symbol.for("wolfpack.engine.limitsHooks")] ??= new Map<string, LimitsHook>()) as Map<string, LimitsHook>;

async function readOne(hook: LimitsHook): Promise<LimitReading[]> {
  const { id, label, declared = { provider: id, providerLabel: label }, read } = hook;
  const unavailable = (why: string): LimitReading[] => {
    console.warn(`plug-in ${id}: limits unavailable (${why})`);
    return [{ ...declared, plan: null, status: "unavailable", readAt: new Date().toISOString(), limits: [] }];
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let call = hook.running;
    if (!call || Date.now() - call.since >= ABANDON_MS) {
      const next = { since: Date.now(), result: Promise.resolve().then(read) };
      const clear = () => void (hook.running === next && (hook.running = undefined));
      next.result.then(clear, clear);
      hook.running = call = next;
    }
    const result = await Promise.race([call.result, new Promise<typeof TIMEOUT>((done) => (timer = setTimeout(done, TIMEOUT_MS, TIMEOUT)))]);
    if (result === TIMEOUT) return unavailable(`no answer in ${TIMEOUT_MS / 1000} s`);
    const parsed = LimitReadingSchema.array().max(32).safeParse(result);
    // Only the path is logged: values and error messages may hold account details.
    return parsed.success ? parsed.data : unavailable(`invalid data at ${parsed.error.issues[0]?.path.join(".") || "the top level"}`);
  } catch {
    return unavailable("the hook threw");
  } finally {
    clearTimeout(timer);
  }
}

export async function readPluginLimits(): Promise<{ plugin: string; readings: LimitReading[] }[]> {
  return Promise.all([...limitsHooks.values()].map(async (hook) => ({ plugin: hook.id, readings: await readOne(hook) })));
}
