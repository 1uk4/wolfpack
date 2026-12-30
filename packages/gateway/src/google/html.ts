const MAX_HTML = 500_000;

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  euro: "€",
  pound: "£",
  copy: "©",
  reg: "®",
  trade: "™",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  deg: "°",
  times: "×",
  szlig: "ß",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  agrave: "à",
  aacute: "á",
  acirc: "â",
  ccedil: "ç",
  egrave: "è",
  eacute: "é",
  ecirc: "ê",
  iacute: "í",
  ntilde: "ñ",
  oacute: "ó",
  ocirc: "ô",
  uacute: "ú",
};

function entity(whole: string, name: string): string {
  if (!name.startsWith("#")) return Object.hasOwn(NAMED, name) ? NAMED[name]! : whole;
  const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

const decoded = (value: string) => value.replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z]{2,8});/g, entity);

const TAG_START = /[A-Za-z/!?]/;
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const BREAKS = new Set(["br", "/p", "/div", "/tr", "/li"]);

export function htmlText(source: string): string {
  const html = source.slice(0, MAX_HTML);
  const out: string[] = [];
  let link = "";
  const closeLink = () => {
    if (link) out.push(` (link: ${link})`);
    link = "";
  };
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    out.push(decoded(html.slice(at, open < 0 ? html.length : open)));
    if (open < 0) break;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    if (!TAG_START.test(html.charAt(open + 1))) {
      out.push("<");
      at = open + 1;
      continue;
    }
    const close = html.indexOf(">", open + 1);
    if (close < 0) {
      out.push(decoded(html.slice(open)));
      break;
    }
    const tag = html.slice(open + 1, close);
    const name = /^\/?[A-Za-z0-9]*/.exec(tag)![0].toLowerCase();
    at = close + 1;
    if (name === "script" || name === "style") {
      const end = new RegExp(`</${name}`, "gi");
      end.lastIndex = at;
      const found = end.exec(html);
      const after = found ? html.indexOf(">", found.index) : -1;
      at = after < 0 ? html.length : after + 1;
    } else if (name === "a") {
      closeLink();
      const href = HREF.exec(tag);
      link = decoded(href?.[1] ?? href?.[2] ?? href?.[3] ?? "");
    } else if (name === "/a") closeLink();
    else if (BREAKS.has(name)) out.push("\n");
  }
  closeLink();
  if (source.length > MAX_HTML) out.push("\n[the rest of this HTML was left out]");
  return out.join("");
}
