import { GatewayError } from "../errors.js";
import { fields, startOf, text, type Event } from "./event.js";
import { bareAddress } from "./mime.js";

const MAX_SUMMARY_CHARS = 20_000;
const BLANK_RUN = /[ \r\n]{8,}/gu;
const UNSHOWABLE =
  /(?<!\p{Extended_Pictographic})\uFE0F(?!(?<=[0-9#*]\uFE0F)\u20E3)|(?!\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800"\\]|(?! )\p{Zs}/gu;

function run(blank: string): string {
  const length = [...blank].length;
  const what = /^ +$/.test(blank) ? "spaces" : /^\n+$/.test(blank) ? "line breaks" : "spaces and line breaks";
  return `[${length} ${what}]`;
}

const UNSHOWABLE_OR_RUN = new RegExp(`${BLANK_RUN.source}|${UNSHOWABLE.source}`, "gu");

function shown(value: string): string {
  const escaped = value.replace(UNSHOWABLE_OR_RUN, (found) => {
    if ([...found].length >= 8) return run(found);
    return found === '"' || found === "\\" ? `\\${found}` : `\\u{${found.codePointAt(0)!.toString(16)}}`;
  });
  return `"${escaped}"`;
}

export function summaryOf(lines: string[]): string {
  const summary = lines.join("\n");
  if (summary.length <= MAX_SUMMARY_CHARS) return summary;
  const longest = lines.reduce((a, b) => (b.length > a.length ? b : a));
  const field = longest.split(": ")[0]!.replace(" (text from Google)", "");
  const size = `${summary.length} characters, the limit is ${MAX_SUMMARY_CHARS}; the longest is ${field}`;
  throw new GatewayError("refused", `this is too large to show the owner in full (${size}), so nothing was asked or changed`);
}

export interface Details {
  title?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
  location?: string | undefined;
  description?: string | undefined;
}

export function detailLines(prefix: string, details: Details): string[] {
  return (["title", "start", "end", "location", "description"] as const).flatMap((key) => {
    const value = details[key];
    return value === undefined ? [] : [`${prefix}${key}: ${shown(value)}`];
  });
}

const unshowable = (what: string) => new GatewayError("refused", `the event's ${what} cannot be shown to the owner, so nothing was asked or changed`);
const google = (label: string, value: string) => `${label} (text from Google): ${shown(value)}`;

function guestLines(event: Event): string[] {
  const attendees = event["attendees"] ?? [];
  const omitted = event["attendeesOmitted"] !== undefined && event["attendeesOmitted"] !== false;
  if (!Array.isArray(attendees)) return ["Guests already on it: unknown, the list could not be read"];
  const list = attendees.map((a) => {
    const email = text(fields(a)["email"]);
    return !email ? "(no address)" : bareAddress(email) ? email : shown(email);
  });
  const count = `${omitted ? "at least " : ""}${list.length}`;
  const note = omitted ? " (the list is not complete)" : "";
  return [`Guests already on it: ${count}${list.length ? `, from Google: ${list.join(", ")}` : ""}${note}`];
}

function zoneLines(event: Event): string[] {
  const [start, end] = [text(fields(event["start"])["timeZone"]), text(fields(event["end"])["timeZone"])];
  if (!start && !end) return ["Its time zone: not given"];
  if (start === end) return [google("Its time zone", start)];
  return [google("Its start time zone", start), google("Its end time zone", end)];
}

export function eventLines(eventId: string, event: Event): string[] {
  const organizer = fields(event["organizer"]);
  return [
    `Event: ${eventId}`,
    google("Its title", text(event["summary"])),
    google("Its start", startOf(event["start"])),
    google("Its end", startOf(event["end"])),
    ...zoneLines(event),
    google("Its location", text(event["location"])),
    ...(organizer["self"] === true ? [] : [google("Its organiser", text(organizer["email"]))]),
    ...guestLines(event),
    ...(event["recurrence"] === undefined ? [] : ["Repeats: this is the whole series, every occurrence"]),
    ...(event["recurringEventId"] === undefined ? [] : ["Repeats: this is one occurrence of a series"]),
  ];
}

function list(value: unknown, what: string): Event[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw unshowable(what);
  return value.map(fields);
}

function conferenceLines(event: Event): string[] {
  const link = event["hangoutLink"];
  if (link !== undefined && typeof link !== "string") throw unshowable("video call link");
  const lines = link ? [google("Its conference link", link)] : [];
  if (event["conferenceData"] === undefined) return lines;
  const conference = fields(event["conferenceData"]);
  const entries = list(conference["entryPoints"], "video call");
  if (!entries.length && !link) throw unshowable("video call");
  for (const entry of entries) {
    if (!text(entry["uri"])) throw unshowable("video call");
    for (const key of ["uri", "label", "pin", "accessCode", "meetingCode", "passcode", "password"]) {
      if (text(entry[key])) lines.push(google(key === "uri" ? "Its conference link" : `Its conference ${key}`, text(entry[key])));
    }
  }
  if (text(conference["notes"])) lines.push(google("Its conference notes", text(conference["notes"])));
  return lines;
}

export function guestRights(event: Event): string[] {
  const modify = event["guestsCanModify"];
  const rights = [
    ["change the event", modify !== undefined && modify !== false],
    ["invite others", event["guestsCanInviteOthers"] !== false],
    ["see the other guests", event["guestsCanSeeOtherGuests"] !== false],
  ] as const;
  return rights.flatMap(([right, given]) => (given ? [`New guests will be able to ${right}.`] : []));
}

export function invitationLines(event: Event): string[] {
  for (const key of ["summary", "location", "description"]) {
    if (event[key] !== undefined && typeof event[key] !== "string") throw unshowable(key);
  }
  if (["start", "end"].some((key) => event[key] !== undefined && !startOf(event[key]))) throw unshowable("times");
  if (event["gadget"] !== undefined) throw unshowable("gadget");
  const attachments = list(event["attachments"], "attachments").flatMap((file) => {
    const parts = [
      ["Its attachment", file["title"]],
      ["Its attachment link", file["fileUrl"]],
    ] as const;
    if (parts.some(([, value]) => value !== undefined && typeof value !== "string")) throw unshowable("attachments");
    const lines = parts.flatMap(([label, value]) => (text(value) ? [google(label, text(value))] : []));
    if (!lines.length) throw unshowable("attachments");
    return lines;
  });
  const source = fields(event["source"]);
  return [
    ...guestRights(event),
    google("Its description", text(event["description"])),
    ...conferenceLines(event),
    ...attachments,
    ...["title", "url"].flatMap((key) => (text(source[key]) ? [google(`Its source ${key}`, text(source[key]))] : [])),
    ...(Array.isArray(event["recurrence"]) ? event["recurrence"].map((rule) => google("Its repeat rule", String(rule))) : []),
  ];
}
