// The wolf's draft for a new loop. Mock, deterministic. Real wiring: POST /v1/loops/draft {domain, wolf, description} returns this same shape.
import { WIZARD_DOMAINS, WIZARD_WOLVES } from "../__fixtures__/wizard";
import type { LoopSettings } from "../model";

export interface DraftRequest {
  domain: string;
  wolf: string;
  description: string;
}
export interface LoopDraft {
  title: string;
  prompt: string;
  settings: LoopSettings;
}

/** The domains and wolves the wizard offers; `extra` are domains that already have loops. */
export function wizardOptions(extra: readonly string[] = []): { domains: string[]; wolves: string[] } {
  return { domains: [...new Set([...WIZARD_DOMAINS, ...extra])].sort(), wolves: WIZARD_WOLVES };
}

function cronFor(text: string): string {
  const t = text.toLowerCase();
  const mins = /every (\d+) minutes?/.exec(t);
  if (mins) return `*/${Math.min(59, Math.max(1, +mins[1]!))} * * * *`;
  if (/every hour|hourly/.test(t)) return "0 * * * *";
  if (/every week|weekly/.test(t)) return "0 9 * * 1";
  if (/every day|daily|every night/.test(t)) return "0 9 * * *";
  return "0 9 * * 1-5"; // "every morning" and anything else: weekdays 09:00
}

export async function draftLoop(req: DraftRequest, delayMs = 600): Promise<LoopDraft> {
  await new Promise((r) => setTimeout(r, delayMs));
  const text = req.description.trim();
  const first = (text.split(/[.\n]/)[0] ?? "").trim();
  const title = (first.charAt(0).toUpperCase() + first.slice(1)).slice(0, 60) || "New loop";
  return {
    title,
    prompt: `${text}\n\nWhen done, finish with a one-line summary of what you did.`,
    settings: { repeat: cronFor(text), whenBusy: "wait", ifOffline: "skip", dropAfterMinutes: 30, durationMinutes: 15 },
  };
}
