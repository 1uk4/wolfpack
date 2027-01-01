import { AsyncLocalStorage } from "node:async_hooks";
import { GatewayError, type FailureKind } from "./errors.js";

export class Operation {
  private readonly controller = new AbortController();
  private readonly network = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private readonly onAbort: () => void;
  failure: { kind: FailureKind; message: string } | undefined;
  callAttempts = 0;
  callSent = false;
  callRefused = false;
  repliesSent = 0;
  bytes = 0;

  constructor(
    timeoutMs: number,
    private readonly caller?: AbortSignal,
    readonly maxBytes = Infinity,
  ) {
    this.timer = setTimeout(() => this.fail("timeout", "the service did not answer in time"), timeoutMs);
    this.onAbort = () => this.fail("aborted", "the request was cancelled");
    if (caller?.aborted) this.onAbort();
    else caller?.addEventListener("abort", this.onAbort, { once: true });
  }

  /** For the library: aborted only when the operation fails. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** For connections: also aborted once the operation has settled, so nothing is sent or held open after it. */
  get wire(): AbortSignal {
    return this.network.signal;
  }

  fail(kind: FailureKind, message: string): GatewayError {
    this.failure ??= { kind, message };
    this.controller.abort();
    this.network.abort();
    return new GatewayError(kind, message, this.callSent);
  }

  end(): void {
    this.network.abort();
    clearTimeout(this.timer);
    this.caller?.removeEventListener("abort", this.onAbort);
  }
}

export const current = new AsyncLocalStorage<Operation>();
