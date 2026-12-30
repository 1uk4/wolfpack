import { AsyncLocalStorage } from "node:async_hooks";
import { GatewayError, type FailureKind } from "./errors.js";

export class Operation {
  private readonly controller = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private readonly onAbort: () => void;
  failure: { kind: FailureKind; message: string } | undefined;
  callAttempts = 0;
  callSent = false;

  constructor(
    timeoutMs: number,
    private readonly caller?: AbortSignal,
  ) {
    this.timer = setTimeout(() => this.fail("timeout", "the service did not answer in time"), timeoutMs);
    this.onAbort = () => this.fail("aborted", "the request was cancelled");
    if (caller?.aborted) this.onAbort();
    else caller?.addEventListener("abort", this.onAbort, { once: true });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  fail(kind: FailureKind, message: string): GatewayError {
    this.failure ??= { kind, message };
    this.controller.abort();
    return new GatewayError(kind, message, this.callSent);
  }

  end(): void {
    clearTimeout(this.timer);
    this.caller?.removeEventListener("abort", this.onAbort);
  }
}

export const current = new AsyncLocalStorage<Operation>();
