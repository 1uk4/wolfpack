const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN = /^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const DISPLAY_NAME = /^[^<>"\\,;:@()[\]]{1,100}$/;
const MESSAGE_ID = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/;

export const headerSafe = (value: string): boolean => !UNSAFE.test(value);
export const messageId = (value: string): boolean => MESSAGE_ID.test(value) && value.includes("@");

export function bareAddress(value: string): boolean {
  const at = value.lastIndexOf("@");
  return at > 0 && at <= 64 && value.length <= 254 && LOCAL.test(value.slice(0, at)) && DOMAIN.test(value.slice(at + 1));
}

const MAX_MAILBOX = 400;
const QUOTED_NAME = /^"[^"\\]{1,100}"$/;

interface Entry {
  name?: string;
  address: string;
}

function split(value: string): Entry {
  const open = value.lastIndexOf("<");
  if (open < 0 || !value.endsWith(">")) return { address: value };
  let end = open;
  while (value[end - 1] === " ") end--;
  return { name: value.slice(0, end), address: value.slice(open + 1, -1) };
}

export function mailbox(value: string): boolean {
  if (value.length > MAX_MAILBOX) return false;
  const { name, address } = split(value);
  return headerSafe(value) && bareAddress(address) && (!name || DISPLAY_NAME.test(name) || QUOTED_NAME.test(name));
}

function outsideQuotes(value: string): string {
  let out = "";
  let quoted = false;
  for (let at = 0; at < value.length; at++) {
    const char = value[at];
    if (quoted && char === "\\") at++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted) out += char;
  }
  return quoted ? `${out}"` : out;
}

export const hasComment = (list: string): boolean => outsideQuotes(list).includes("(");

export const readable = ({ name, address }: Entry): boolean => bareAddress(address) && !/[<>"@:;\\]/.test(outsideQuotes(name ?? ""));

export const hasName = ({ name }: Entry): boolean => Boolean(name?.replaceAll('"', "").trim());

export const addresses = (list: string): string[] => entries(list).map((entry) => entry.address);

export function entries(list: string): Entry[] {
  const out: Entry[] = [];
  let quoted = false;
  let angled = false;
  let from = 0;
  const take = (to: number) => {
    const one = list.slice(from, to).trim();
    if (one) out.push(split(one));
    from = to + 1;
  };
  for (let at = 0; at < list.length; at++) {
    const char = list[at];
    if (quoted && char === "\\") at++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "<" || char === ">")) angled = char === "<";
    else if (!quoted && !angled && char === ",") take(at);
  }
  take(list.length);
  return out;
}

function encodedWords(value: string): string {
  const words: string[] = [];
  let chunk = "";
  for (const char of value) {
    if (Buffer.byteLength(chunk + char) > 39) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString("base64")}?=`).join("\r\n ");
}

const plain = (value: string) => /^[\x20-\x7e]*$/.test(value) && !value.includes("=?");

function formatted(value: string): string {
  const { name, address } = split(value);
  if (!name) return address;
  const bare = QUOTED_NAME.test(name) ? name.slice(1, -1) : name;
  return plain(bare) ? `"${bare}" <${address}>` : `${encodedWords(bare)}\r\n <${address}>`;
}

export function fromHeader(value: string): string | undefined {
  if (value.length <= MAX_MAILBOX && /^[\x20-\x7e]+$/.test(value)) return value;
  return mailbox(value) ? formatted(value) : undefined;
}

export interface Mail {
  from?: string | undefined;
  to?: string[] | undefined;
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
  subject: string;
  body: string;
  inReplyTo?: string | undefined;
  references?: string[] | undefined;
}

export function rawMessage({ from, to, cc, bcc, subject, body, inReplyTo, references }: Mail): string {
  const headers: string[] = [];
  const add = (name: string, value: string | undefined) => {
    if (value) headers.push(`${name}: ${value}`);
  };
  const list = (values: string[] | undefined) => values?.map(formatted).join(",\r\n ");
  add("From", from);
  add("To", list(to));
  add("Cc", list(cc));
  add("Bcc", list(bcc));
  add("Subject", plain(subject) ? subject : encodedWords(subject));
  add("In-Reply-To", inReplyTo);
  add("References", inReplyTo && (references?.length ? references : [inReplyTo]).join("\r\n "));
  headers.push("MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64");
  const content = Buffer.from(body.replace(/\r\n|\r|\n/g, "\r\n"))
    .toString("base64")
    .replace(/.{76}/g, "$&\r\n");
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${content}`).toString("base64url");
}
