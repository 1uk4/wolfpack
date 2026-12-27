const DELIM = /\r?\n\r?\n/;
/** Longest delimiter prefix that can straddle two pushes (`\r\n\r` of `\r\n\r\n`). */
const TAIL = 3;

/**
 * Splits SSE text into blocks at a blank line (`\n\n` or `\r\n\r\n`) in linear time:
 * text without a delimiter is only collected (and only its seam with the previous text is checked), never re-scanned or re-joined.
 */
export function createSseSplitter(): { push(text: string): string[]; pending(): number } {
  let parts: string[] = [];
  let len = 0;
  let tail = "";
  return {
    push(text) {
      const seam = tail + text;
      if (!DELIM.test(seam)) {
        parts.push(text);
        len += text.length;
        tail = seam.slice(-TAIL);
        return [];
      }
      let buf = parts.join("") + text;
      const blocks: string[] = [];
      for (;;) {
        const m = DELIM.exec(buf);
        if (!m) break;
        blocks.push(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
      }
      parts = buf ? [buf] : [];
      len = buf.length;
      tail = buf.slice(-TAIL);
      return blocks;
    },
    pending: () => len,
  };
}
