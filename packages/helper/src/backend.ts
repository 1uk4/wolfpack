import type { ListedTool } from "@wolfpack/gateway";
import type { State } from "./state.js";

export type Connection = State["users"][number]["services"][number]["connection"] & { service: string };

export interface ServiceTool {
  definition: string;
  run(args: unknown, signal: AbortSignal): Promise<unknown>;
  /** Closes what the lookup opened, in a few seconds at most. */
  done?(): Promise<void>;
}

/** No such tool. The session is still to be closed, after the list turn. */
interface MissingTool {
  definition?: undefined;
  done(): Promise<void>;
}

export interface Listing {
  tools: ListedTool[];
  omitted: number;
  done?(): Promise<void>;
}

export class ListTooLarge extends Error {
  constructor() {
    super("tool list too large");
  }
}

/** The service ran the call, and its answer is over the cap. */
export class ResultTooLarge extends Error {
  constructor() {
    super("result too large: the call may have run, do not repeat it");
  }
}

/** Not `sent`: the call will not run. Anything else thrown may have run. */
export class CallFailed extends Error {
  constructor(readonly sent: boolean) {
    super("service call failed");
  }
}

/** Where calls go. Every method must honour the signal: a call that never settles holds one of its user's slots. Whatever `run` and `list` return reaches the wolf, so it must never carry the key. */
export interface ServiceBackend {
  tool(connection: Connection, name: string, signal: AbortSignal): Promise<ServiceTool | MissingTool | undefined>;
  list(connection: Connection, signal: AbortSignal): Promise<Listing>;
}
