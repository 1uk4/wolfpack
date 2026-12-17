/**
 * The focus classifier (F13 task 6, 04-thread.md sections 3 and 5, ADR 0038). After each turn of a thread that has a
 * focus, the FAST model reads the owner's last message and says one of:
 *
 *   stay    the message belongs to the focus: nothing happens
 *   switch  the owner means another item: a switch card ("Switch focus to X?"  Yes / Stay), after 2 confident turns
 *           for the same item and with no cooldown
 *   scope   new work outside the focus: the scope card (the mid-build card, mid-build-card.ts), at once
 *
 * Precedence: ONE classifier card is pending per thread (`ClassifierSlots`, shared with the mid-build card). While it is
 * pending nothing is raised (the model is not asked) and the owner's messages are HELD; they are filed when the card
 * settles: Yes to the new focus, Stay (and any scope answer, skip) to the old focus. A Stay also sets a cooldown of 5
 * turns for switch cards.
 *
 * Settings (`<den>/wolfd/home-settings.json`): `focusClassifier` (default true: raising a card is not an auto action) and
 * `focusClassifierModel` (default "fast", the tier or model id the caller resolves). The prompt is editable at
 * `<den>/wolfd/focus-classifier-prompt.md`; the default below is used when the file is absent. The model call, the focus
 * write and the note write are injected (wolfd wires them; tests stand in). All auto options stay off by default.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readFocus } from "@wolfpack/memory";
import type { Card, CardAnswers } from "@wolfpack/protocol";
import { ClassifierSlots } from "./classifier-slots.js";
import { MidBuildCards, MID_BUILD_TOOL, type MidBuildDeps, type MidBuildOutcome, type MidBuildWork, type MidBuildProposal } from "./mid-build-card.js";
import { writeHomeSettingsKeys } from "./threads.js";

export const SWITCH_TOOL = "switch_focus";
export const SWITCH_CONFIDENT_TURNS = 2;
export const SWITCH_COOLDOWN_TURNS = 5;
export const CLASSIFIER_PROMPT_FILE = join("wolfd", "focus-classifier-prompt.md");

export const DEFAULT_CLASSIFIER_PROMPT = [
  "You watch a conversation between an owner and a coding wolf that is focused on one work item.",
  "Read the owner's last message and the current focus, and answer with ONE json object, nothing else:",
  '  {"verdict":"stay"}                                       the message is about the focus, or is small talk',
  '  {"verdict":"switch","item":"work-<domain>-<id>","title":"<short title>"}   the owner asks to work on a different, named work item',
  '  {"verdict":"scope","title":"<short title>","body":"<one sentence>"}        the owner describes new work that is not part of the focus',
  "When unsure, answer stay.",
].join("\n");

export interface ClassifierSettings {
  enabled: boolean;
  model: string;
}

export function loadClassifierSettings(den: string): ClassifierSettings {
  try {
    const raw = JSON.parse(readFileSync(join(den, "wolfd", "home-settings.json"), "utf8")) as { focusClassifier?: unknown; focusClassifierModel?: unknown } | null;
    const model = typeof raw?.focusClassifierModel === "string" && raw.focusClassifierModel.trim() ? raw.focusClassifierModel.trim() : "fast";
    return { enabled: raw?.focusClassifier !== false, model };
  } catch {
    return { enabled: true, model: "fast" };
  }
}

export function saveClassifierSettings(den: string, s: Partial<ClassifierSettings>): void {
  writeHomeSettingsKeys(den, {
    ...(s.enabled !== undefined ? { focusClassifier: s.enabled ? null : false } : {}),
    ...(s.model !== undefined ? { focusClassifierModel: s.model === "fast" ? null : s.model } : {}),
  });
}

export function loadClassifierPrompt(den: string): string {
  try {
    const text = readFileSync(join(den, CLASSIFIER_PROMPT_FILE), "utf8").trim();
    return text || DEFAULT_CLASSIFIER_PROMPT;
  } catch {
    return DEFAULT_CLASSIFIER_PROMPT;
  }
}

export interface ClassifierModelRequest {
  /** The tier or model id from the settings (default "fast"). */
  model: string;
  system: string;
  message: string;
}

export interface ClassifierDeps {
  den: string;
  work: MidBuildWork;
  /** One fast-model completion; returns the reply text. Unset on a wolf with no model: the classifier raises nothing. */
  model?(req: ClassifierModelRequest): Promise<string>;
  /** Yes on the switch card: focus the thread on the item (the server writes focus and emits `thread.focus-changed`). */
  switchFocus(threadId: string, itemId: string): Promise<void>;
  /** File a held note on a work item (the Work API note route). False: it could not be written. */
  fileNote(itemId: string, text: string): Promise<boolean>;
  /** A switch card is pending (true) or settled (false): stamping of the thread's messages waits for the answer. */
  holdStamps?(threadId: string, on: boolean): Promise<void>;
  detour?(threadId: string, proposal: MidBuildProposal): Promise<void>;
  itemState?: MidBuildDeps["itemState"];
}

export type ClassifierRaise = { kind: "card"; card: Card } | { kind: "auto"; outcome: MidBuildOutcome } | { kind: "none" };

type Verdict = { kind: "stay" } | { kind: "switch"; item: string; title?: string } | { kind: "scope"; title: string; body?: string };

const WORK_ID = /^work-[A-Za-z0-9_-]+-[A-Za-z0-9]+$/;

export function parseVerdict(reply: string): Verdict {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return { kind: "stay" };
  try {
    const v = JSON.parse(reply.slice(start, end + 1)) as { verdict?: unknown; item?: unknown; title?: unknown; body?: unknown };
    const title = typeof v.title === "string" ? v.title.trim() : "";
    if (v.verdict === "switch" && typeof v.item === "string" && WORK_ID.test(v.item)) return { kind: "switch", item: v.item, ...(title ? { title } : {}) };
    if (v.verdict === "scope" && title) return { kind: "scope", title, ...(typeof v.body === "string" && v.body.trim() ? { body: v.body.trim() } : {}) };
  } catch {
    /* an unreadable reply counts as stay */
  }
  return { kind: "stay" };
}

export function switchCard(target: string, title?: string): Card {
  return {
    tool: SWITCH_TOOL,
    title: `Switch focus to ${title ?? target}?`,
    fields: [
      {
        id: "choice",
        kind: "single",
        label: `Switch focus to ${title ? `${title} (${target})` : target}?`,
        allowOther: false,
        options: [
          { label: "Yes", value: "yes" },
          { label: "Stay", value: "stay" },
        ],
      },
    ],
  };
}

const valueOf = (answers: CardAnswers, id: string): string => {
  const a = answers[id] as { value?: unknown } | undefined;
  return typeof a?.value === "string" ? a.value : "";
};

export class FocusClassifier {
  readonly slots = new ClassifierSlots();
  readonly cards: MidBuildCards;
  private readonly lastText = new Map<string, string>();
  private readonly streak = new Map<string, { item: string; n: number }>();
  private readonly cooldown = new Map<string, number>();

  constructor(private readonly deps: ClassifierDeps) {
    this.cards = new MidBuildCards({ den: deps.den, work: deps.work, slots: this.slots, ...(deps.detour ? { detour: deps.detour } : {}), ...(deps.itemState ? { itemState: deps.itemState } : {}) });
  }

  /** The pending classifier card's kind, if any. */
  pending(threadId: string): "scope" | "switch" | undefined {
    return this.slots.get(threadId)?.kind;
  }

  /** An owner message arrived. While a card is pending it is held (and filed on settle); else it is what the next `turnEnd` classifies. */
  ownerMessage(threadId: string, text: string): "held" | "seen" {
    if (this.slots.has(threadId)) {
      this.slots.hold(threadId, text);
      return "held";
    }
    this.lastText.set(threadId, text);
    return "seen";
  }

  /** A turn of the thread ended: classify the owner's last message. */
  async turnEnd(threadId: string): Promise<ClassifierRaise> {
    const text = this.lastText.get(threadId);
    this.lastText.delete(threadId);
    const none: ClassifierRaise = { kind: "none" };
    if (text === undefined || !this.deps.model || this.slots.has(threadId)) return none;
    const settings = loadClassifierSettings(this.deps.den);
    if (!settings.enabled) return none;
    const focus = await this.cards.liveFocus(threadId);
    if (!focus || focus === "unavailable") return none;
    const cooling = this.cooldown.get(threadId) ?? 0;
    if (cooling > 0) this.cooldown.set(threadId, cooling - 1);
    let verdict: Verdict;
    try {
      const focusLine = `Focus: workspace ${focus.workspace}${focus.itemId ? `, item ${focus.itemId}` : ""}`;
      verdict = parseVerdict(await this.deps.model({ model: settings.model, system: loadClassifierPrompt(this.deps.den), message: `${focusLine}\nOwner message:\n${text}` }));
    } catch {
      return none; // a failed model call raises nothing
    }
    if (verdict.kind === "scope") {
      this.streak.delete(threadId);
      const r = await this.cards.raise(threadId, { title: verdict.title, ...(verdict.body ? { body: verdict.body } : {}) });
      return r.kind === "card" ? { kind: "card", card: r.card } : r.kind === "auto" ? { kind: "auto", outcome: r.outcome } : none;
    }
    if (verdict.kind !== "switch" || verdict.item === focus.itemId || cooling > 0) {
      this.streak.delete(threadId);
      return none;
    }
    const s = this.streak.get(threadId);
    const n = s?.item === verdict.item ? s.n + 1 : 1;
    if (n < SWITCH_CONFIDENT_TURNS) {
      this.streak.set(threadId, { item: verdict.item, n });
      return none;
    }
    this.streak.delete(threadId);
    await this.deps.holdStamps?.(threadId, true); // what is written before the card belongs to the old focus
    this.slots.set(threadId, { kind: "switch", target: verdict.item, ...(verdict.title ? { title: verdict.title } : {}) });
    return { kind: "card", card: switchCard(verdict.item, verdict.title) };
  }

  /** The owner answered the pending card (`tool` is the card's tool). Acts, frees the slot, then files the held notes. */
  async settle(threadId: string, tool: string, answers: CardAnswers): Promise<void> {
    const slot = this.slots.get(threadId);
    if (!slot) throw new Error(`no classifier card is pending on ${threadId}`);
    const old = this.focusItem(threadId);
    let fileTo = old;
    if (slot.kind === "switch") {
      if (tool !== SWITCH_TOOL) throw new Error(`the pending card on ${threadId} is a switch card`);
      if (valueOf(answers, "choice") === "yes") {
        await this.deps.switchFocus(threadId, slot.target);
        fileTo = slot.target;
      } else {
        this.cooldown.set(threadId, SWITCH_COOLDOWN_TURNS);
      }
      this.slots.delete(threadId);
      await this.deps.holdStamps?.(threadId, false); // the focus is final: the held notes are stamped with it
    } else {
      if (tool !== MID_BUILD_TOOL) throw new Error(`the pending card on ${threadId} is a scope card`);
      await this.cards.settle(threadId, answers); // frees the slot only once it did what the answer says
    }
    await this.fileHeld(threadId, fileTo);
  }

  /** The owner dismissed the card: the focus is unchanged and the held notes go to it. */
  async skip(threadId: string): Promise<void> {
    if (!this.slots.has(threadId)) return;
    const wasSwitch = this.slots.get(threadId)?.kind === "switch";
    this.slots.delete(threadId);
    if (wasSwitch) await this.deps.holdStamps?.(threadId, false);
    await this.fileHeld(threadId, this.focusItem(threadId));
  }

  /** The thread was replaced, dropped or closed: forget its card, release a switch card's stamp hold and file the held notes to the focus item like a dismiss does. */
  async drop(threadId: string): Promise<void> {
    const wasSwitch = this.slots.get(threadId)?.kind === "switch";
    this.slots.delete(threadId);
    this.lastText.delete(threadId);
    this.streak.delete(threadId);
    if (wasSwitch) await this.deps.holdStamps?.(threadId, false);
    const item = this.focusItem(threadId);
    if (item) await this.fileHeld(threadId, item);
    const left = this.slots.takeHeld(threadId); // nowhere to file them (no focus item), or filing failed: they go with the thread
    if (left.length) console.log(`[classifier] ${left.length} held note(s) on ${threadId} dropped with the thread (${item ? "filing failed" : "no focus item"})`);
  }

  private focusItem(threadId: string): string | undefined {
    const f = readFocus(this.deps.den, threadId);
    return f?.itemId ?? f?.featureId;
  }

  private async fileHeld(threadId: string, item: string | undefined): Promise<void> {
    const notes = this.slots.takeHeld(threadId);
    if (!item) {
      this.slots.restoreHeld(threadId, notes); // a workspace-only focus has nowhere to file: keep them held
      return;
    }
    const failed: typeof notes = [];
    for (const n of notes) {
      try {
        if (!(await this.deps.fileNote(item, n.text))) failed.push(n);
      } catch {
        failed.push(n);
      }
    }
    this.slots.restoreHeld(threadId, failed);
  }
}
