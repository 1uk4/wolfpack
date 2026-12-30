import { LimitReadingSchema, type LimitReading } from "@wolfpack/protocol";

const TIMEOUT_MS = 20_000;
const TIMEOUT = Symbol("timeout");

export type LimitsProvider = Pick<LimitReading, "provider" | "providerLabel">;

export interface LimitsHook {
  id: string;
  label: string;
  declared?: LimitsProvider;
  read: () => Promise<unknown>;
  running?: Promise<unknown>;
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
    hook.running ??= Promise.resolve()
      .then(read)
      .finally(() => (hook.running = undefined));
    const result = await Promise.race([hook.running, new Promise<typeof TIMEOUT>((done) => (timer = setTimeout(done, TIMEOUT_MS, TIMEOUT)))]);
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
