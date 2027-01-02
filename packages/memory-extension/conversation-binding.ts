/**
 * The focus of a conversation's thread (ADR 0036): `<den>/wolfd/focus/<thread id>.json`, found through the
 * conversation -> thread map. There is no binding file and no holder lookup: any number of threads may focus one
 * item (exclusivity is the hub's `PUT /v1/work/:id/hold`, taken by `task_claim`).
 *
 * Focus is stored at the LINEAGE ROOT. A user fork resolves through its lineageRoot, so it shares its lineage's
 * focus. A task-owned conversation (subagent) resolves through its owner's lineage and is read-only: it sees the
 * focus but never writes it. Always read from disk, never cached.
 */
import { readFocusOfConversation, threadOfConversation, type Focus } from "@wolfpack/memory";
export { readFocusOfConversation, type Focus };
import type { ConversationClass, ConversationReads } from "@wolfpack/engine/extension";

/** What focus code needs from a tool / hook / section context. */
export interface BindingScope {
  wolfDen: string;
  conversationId: number;
  conversation?: Pick<ConversationReads, "classify" | "classifyOther">;
}

/** Where this conversation's focus lives (its lineage root), and whether it may write it. */
export async function resolveBindingRoot(scope: BindingScope): Promise<{ root: number; readOnly: boolean }> {
  let cls: ConversationClass | undefined;
  try {
    cls = await scope.conversation?.classify();
  } catch {
    /* unknown: treat as a root */
  }
  if (!cls || cls.kind === "root") return { root: scope.conversationId, readOnly: false };
  if (cls.kind === "fork") return { root: cls.lineageRoot, readOnly: false };
  // Task-owned: the owner's lineage, read-only.
  let owner = cls.ownerConversationId;
  for (let hops = 0; hops < 8; hops++) {
    const oc = await scope.conversation?.classifyOther?.(owner);
    if (!oc || oc.kind === "root") break;
    if (oc.kind === "fork") {
      owner = oc.lineageRoot;
      break;
    }
    owner = oc.ownerConversationId;
  }
  return { root: owner, readOnly: true };
}

/** The focused item of this conversation's thread (through its lineage), read fresh. Null when it focuses no item. */
export async function readConversationBinding(scope: BindingScope): Promise<{ binding: (Focus & { itemId: string }) | null; root: number; readOnly: boolean }> {
  const { root, readOnly } = await resolveBindingRoot(scope);
  const f = readFocusOfConversation(scope.wolfDen, root);
  return { binding: f?.itemId ? (f as Focus & { itemId: string }) : null, root, readOnly };
}

export async function originThread(scope: BindingScope): Promise<string | undefined> {
  const own = await scope.conversation?.classify().catch(() => undefined);
  const cid = own?.kind === "task" ? (await resolveBindingRoot(scope)).root : scope.conversationId;
  const thread = threadOfConversation(scope.wolfDen, cid);
  return thread.startsWith("conv-") ? undefined : thread;
}
