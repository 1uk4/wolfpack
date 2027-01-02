import type { DebugRecord } from "@wolfpack/debug";

export type Fact = Omit<DebugRecord, "v" | "src">;
export type Probe = (emit: (fact: Fact) => void) => { flush?: () => void; stop: () => void };
