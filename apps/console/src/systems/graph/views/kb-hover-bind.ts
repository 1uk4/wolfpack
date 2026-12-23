// Follows the KB log hover onto the map (the old live-layer's effect): ring the wolf / node / section, focus the flying topic or curator.
import { getKbHover, subscribeKbHover } from "../../../shared/kb-hover";
import type { OverlayHighlight } from "./canvas/live-overlay";
import type { LiveAttachment } from "./live-attach";

export function bindKbHover(
  renderer: { setOverlayHighlight(h: OverlayHighlight | null): void },
  attachment: () => Pick<LiveAttachment, "setKbFocus"> | null,
): () => void {
  const apply = () => {
    const h = getKbHover();
    attachment()?.setKbFocus(h && (h.topicId || h.curator) ? { topicId: h.topicId, curator: h.curator } : null);
    renderer.setOverlayHighlight(
      h && (h.wolf || h.target) ? { wolf: h.wolf, target: h.target, ...(h.sectionPath ? { sectionPath: h.sectionPath } : {}) } : null,
    );
  };
  const off = subscribeKbHover(apply);
  return () => {
    off();
    attachment()?.setKbFocus(null);
    renderer.setOverlayHighlight(null);
  };
}
