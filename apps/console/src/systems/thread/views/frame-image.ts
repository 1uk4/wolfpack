// Image click bridge for sandboxed frames: a script injected into the srcDoc posts the clicked img to the console, which shows it in a modal.
export const FRAME_IMAGE_TYPE = "wolfpack:frame-image";
const MARK = "data-wolfpack-frame-image";

const SCRIPT = `<style ${MARK}>img{cursor:zoom-in}</style><script ${MARK}>document.addEventListener("click",function(e){var t=e.target;if(!t||t.tagName!=="IMG")return;var s=t.currentSrc||t.src;var all=Array.prototype.map.call(document.images,function(i){return i.currentSrc||i.src});parent.postMessage({type:${JSON.stringify(FRAME_IMAGE_TYPE)},src:s,index:all.indexOf(s),srcs:all},"*")});</script>`;

/** Add the click script once, before </body> (or at the end). Idempotent. */
export function injectFrameScript(html: string): string {
  if (html.includes(MARK)) return html;
  const i = html.toLowerCase().lastIndexOf("</body>");
  return i < 0 ? html + SCRIPT : html.slice(0, i) + SCRIPT + html.slice(i);
}

export const isSafeImageSrc = (s: unknown): s is string => typeof s === "string" && (/^data:image\//i.test(s) || /^blob:/i.test(s));

/** Parse a message from the frame: null unless the type matches and every src is a data:image or blob: URL. */
export function parseFrameImage(data: unknown): { srcs: string[]; index: number } | null {
  const d = data as { type?: unknown; src?: unknown; srcs?: unknown } | null;
  if (!d || typeof d !== "object" || d.type !== FRAME_IMAGE_TYPE || !isSafeImageSrc(d.src)) return null;
  const all = Array.isArray(d.srcs) ? d.srcs.filter(isSafeImageSrc) : [];
  const at = all.indexOf(d.src);
  if (at < 0) return { srcs: [d.src], index: 0 };
  return { srcs: all, index: at };
}
