/**
 * Brings a thread's prompt up to date before its next turn. A conversation is reconfigured only when the inputs that can
 * change while wolfd runs (hub instructions, the skills index) differ from what it was composed with: recomposing for
 * nothing would break the provider's prompt cache. Only the instructions are configured, so model and tier picks stay.
 */
import type { ConfigureOptions, EngineConversation } from "@wolfpack/engine/turn";

export interface PromptRefreshDeps {
  /** Every live input of the prompt, as one comparable string. */
  key(): string;
  compose(cwd: string): string | Promise<string>;
  /** The home configuration new and reopened threads start from; its `instructions` are kept current here. */
  desired: ConfigureOptions;
  onChanged(conv: EngineConversation): Promise<void>;
}

export class PromptRefresh {
  private current: string;
  private readonly applied = new Map<EngineConversation["id"], string>();

  /** `composedFrom` is the key read just before `desired.instructions` was composed: inputs that moved since then are picked up. */
  constructor(
    private readonly deps: PromptRefreshDeps,
    composedFrom: string,
  ) {
    this.current = composedFrom;
  }

  /** Recompose the home instructions when the inputs changed. Returns the key they are now composed from. */
  async sync(): Promise<string> {
    const key = this.deps.key();
    if (key !== this.current) {
      this.deps.desired.instructions = await this.deps.compose(this.deps.desired.cwd!);
      this.current = key; // only after compose succeeded, so a failed one is retried
    }
    return key;
  }

  /** `conv` was just configured with a prompt composed from the inputs `key` names. */
  mark(conv: EngineConversation, key: string): void {
    this.applied.set(conv.id, key);
  }

  async apply(conv: EngineConversation): Promise<void> {
    const key = await this.sync();
    if (this.applied.get(conv.id) === key) return;
    const watch = await conv.watch();
    const have = watch.snapshot.agent;
    await watch.stop();
    const want = !have.cwd || have.cwd === this.deps.desired.cwd ? this.deps.desired.instructions : await this.deps.compose(have.cwd);
    if (have.instructions !== want) {
      await conv.configure({ instructions: want });
      await this.deps.onChanged(conv);
    }
    this.applied.set(conv.id, key);
  }
}
