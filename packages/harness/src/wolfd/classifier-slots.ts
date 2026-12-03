/**
 * The one classifier-card slot per thread (F13 task 6, 04-thread.md section 3 "Precedence"). A scope card (the mid-build
 * card) or a switch card takes it; while it is taken no other classifier card is raised. Notes the owner types while a
 * card is pending are held here (cap 20, oldest dropped) and filed when the card settles.
 */
export interface ScopeProposal {
  title: string;
  body?: string;
}

export type ClassifierSlot = { kind: "scope"; proposal: ScopeProposal } | { kind: "switch"; target: string; title?: string };

export interface HeldNote {
  at: string;
  text: string;
}

export const HELD_NOTES_MAX = 20;

export class ClassifierSlots {
  private readonly slots = new Map<string, ClassifierSlot>();
  private readonly held = new Map<string, HeldNote[]>();

  get(threadId: string): ClassifierSlot | undefined {
    return this.slots.get(threadId);
  }

  has(threadId: string): boolean {
    return this.slots.has(threadId);
  }

  set(threadId: string, slot: ClassifierSlot): void {
    this.slots.set(threadId, slot);
  }

  delete(threadId: string): void {
    this.slots.delete(threadId);
  }

  hold(threadId: string, text: string): void {
    const list = this.held.get(threadId) ?? [];
    list.push({ at: new Date().toISOString(), text });
    this.held.set(threadId, list.slice(-HELD_NOTES_MAX));
  }

  /** Put notes that could not be filed back at the front, so the next settle files them (cap applies). */
  restoreHeld(threadId: string, notes: HeldNote[]): void {
    if (notes.length === 0) return;
    this.held.set(threadId, [...notes, ...(this.held.get(threadId) ?? [])].slice(-HELD_NOTES_MAX));
  }

  /** The held notes, oldest first (cleared). */
  takeHeld(threadId: string): HeldNote[] {
    const list = this.held.get(threadId) ?? [];
    this.held.delete(threadId);
    return list;
  }
}
