// Where the bar's finished dictation goes. The bar owns the run, so the words land wherever the owner can see them: the composer when it is mounted,
// the thread page's open note on that thread's own page, else the attached thread's saved draft (also what an unmounted bar's last words become).
import type { AttachedRef } from "../thread/chat-bar";
import { appendTranscript } from "../../systems/thread/model/dictation";
import type { Drafts } from "../../systems/thread/model/drafts";

export interface TranscriptRoute {
  composer: ((t: string) => void) | null;
  pageNote: ((t: string) => void) | null;
  /** The focused pane is the attached thread's own page. */
  onOwn: boolean;
  attached: AttachedRef | null;
  drafts: Drafts;
}

export async function routeTranscript(text: string, r: TranscriptRoute): Promise<void> {
  if (r.composer) return r.composer(text);
  if (r.pageNote && r.onOwn) return r.pageNote(text);
  if (!r.attached) return;
  const id = r.attached.threadId;
  r.drafts.set(id, appendTranscript(await r.drafts.load(id), text));
  await r.drafts.flush();
}
