// The wolf's draft for a new loop. Mock, deterministic. Real wiring: POST /v1/loops/draft {domain, wolf, description} returns this same shape.
import { WIZARD_DOMAINS, WIZARD_WOLVES, type LoopSettings } from "../model";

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
  if (mins) {
    const n = Math.max(1, +mins[1]!);
    if (n < 60) return `*/${n} * * * *`;
    const h = Math.round(n / 60); // 60 or more minutes: the hours preset, rounded (90 -> 2 hours)
    if (h === 1) return "0 * * * *";
    return h >= 24 ? "0 9 * * *" : `0 */${h} * * *`;
  }
  if (/every hour|hourly/.test(t)) return "0 * * * *";
  if (/every week|weekly/.test(t)) return "0 9 * * 1";
  if (/every day|daily|every night/.test(t)) return "0 9 * * *";
  return "0 9 * * 1-5"; // "every morning" and anything else: weekdays 09:00
}

/** PREVIEW STUB: a local, deterministic draft until POST /v1/loops/draft exists. Replace the body with the real call; callers stay the same. */
export async function previewDraftLoop(req: DraftRequest, delayMs = 600): Promise<LoopDraft> {
  await new Promise((r) => setTimeout(r, delayMs));
  if (/fail draft/i.test(req.description)) throw new Error("draft failed"); // mock: reach the error state
  const text = req.description.trim();
  const first = (text.split(/[.\n]/)[0] ?? "").trim();
  const title = (first.charAt(0).toUpperCase() + first.slice(1)).slice(0, 60) || "New loop";
  return {
    title,
    prompt: `${text}\n\nWhen done, finish with a one-line summary of what you did.`,
    settings: { repeat: cronFor(text), whenBusy: "wait", ifOffline: "skip", dropAfterMinutes: 30, durationMinutes: 15 },
  };
}
