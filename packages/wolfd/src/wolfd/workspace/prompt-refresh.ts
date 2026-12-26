/**
 * Brings a thread's prompt up to date before its next turn. A conversation is reconfigured only when the inputs that can
 * change while wolfd runs (hub instructions, the skills index) differ from what it was composed with: recomposing for
 * nothing would break the provider's prompt cache. Only the instructions are configured, so model and tier picks stay.
 */
import type { ConfigureOptions, EngineConversation } from "@wolfpack/engine/turn";

export interface PromptRefreshDeps {
  /** Every live input of the prompt, as one comparable string. */
  key(): string;
  compose(cwd: string): string;
  /** The home configuration new and reopened threads start from; its `instructions` are kept current here. */
  desired: ConfigureOptions;
  onChanged(conv: EngineConversation): Promise<void>;
}

export class PromptRefresh {
  private current: string;
  private readonly applied = new Map<EngineConversation["id"], string>();

  constructor(private readonly deps: PromptRefreshDeps) {
    this.current = deps.key();
  }

  /** Recompose the home instructions when the inputs changed. */
  sync(): void {
    const key = this.deps.key();
    if (key === this.current) return;
    this.current = key;
    this.deps.desired.instructions = this.deps.compose(this.deps.desired.cwd!);
  }

  /** `conv` was just configured from the current inputs. */
  mark(conv: EngineConversation): void {
    this.applied.set(conv.id, this.current);
  }

  async apply(conv: EngineConversation): Promise<void> {
    this.sync();
    const key = this.current;
    if (this.applied.get(conv.id) === key) return;
    const watch = await conv.watch();
    const have = watch.snapshot.agent;
    await watch.stop();
    const want = !have.cwd || have.cwd === this.deps.desired.cwd ? this.deps.desired.instructions : this.deps.compose(have.cwd);
    if (have.instructions !== want) {
      await conv.configure({ instructions: want });
      await this.deps.onChanged(conv);
    }
    this.applied.set(conv.id, key);
  }
}
