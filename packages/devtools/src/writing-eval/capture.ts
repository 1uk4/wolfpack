/** Runs a production code path with an engine that records the first model call and refuses it: no model is ever called. */
import type { Engine } from "@wolfpack/engine";

export interface Captured {
  system: string;
  prompt: string;
}

export async function capture(run: (engine: Engine) => Promise<unknown>): Promise<Captured> {
  let got: Captured | undefined;
  const engine = {
    call: async (_step: string, _schema: unknown, o: Captured) => {
      got ??= { system: o.system, prompt: o.prompt };
      throw new Error("captured: no model call");
    },
  } as unknown as Engine;
  try {
    await run(engine);
  } catch (e) {
    if (!got) throw e;
  }
  if (!got) throw new Error("the production path made no model call for this input");
  return got;
}
