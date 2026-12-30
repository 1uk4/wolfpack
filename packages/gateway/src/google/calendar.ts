import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GatewayError } from "../errors.js";
import { GoogleStatus, type Session } from "./api.js";
import { fields, readEvent, startOf, text, unchanged, when, write, type Event, type StoredEvent } from "./event.js";
import { needsOk } from "./guest-check.js";
import { bareAddress } from "./mime.js";
import { detailLines, eventLines, guestRights, invitationLines, summaryOf, type Details } from "./summary.js";
import { id, tool, type Approval, type Ask, type Tool } from "./tool.js";
import { NOTICE, oneLine, quote } from "./untrusted.js";

const title = z.string().min(1).max(500);
const location = z.string().max(500).optional();
const description = z.string().max(8000).optional();
const details = { title: title.optional(), start: when.optional(), end: when.optional(), location, description };

function timesFit({ start, end }: Details): boolean {
  if (start === undefined && end === undefined) return true;
  if (start === undefined || end === undefined) return false;
  return start.includes("T") === end.includes("T") && Date.parse(end) > Date.parse(start);
}
const TIMES = "give start and end together, both dates or both times, with end after start";

function eventBody({ title, start, end, location, description }: Details, replacing = false): Event {
  const time = (value: string) => {
    const [kind, other] = value.includes("T") ? ["dateTime", "date"] : ["date", "dateTime"];
    return { [kind!]: value, ...(replacing ? { [other!]: null } : {}) };
  };
  return {
    ...(title === undefined ? {} : { summary: title }),
    ...(start === undefined ? {} : { start: time(start) }),
    ...(end === undefined ? {} : { end: time(end) }),
    ...(location === undefined ? {} : { location }),
    ...(description === undefined ? {} : { description }),
  };
}

async function insert(google: Session, event: Event, sendUpdates: "all" | "none"): Promise<string> {
  const eventId = randomUUID().replaceAll("-", "");
  try {
    await write(() => google.send("insertEvent", { query: { sendUpdates }, body: { id: eventId, ...event } }));
  } catch (error) {
    const refusedByGoogle = error instanceof GoogleStatus && error.status < 500 && error.status !== 408;
    if (!(error instanceof GatewayError) || !error.sent || refusedByGoogle) throw error;
    const check = `the event may have been added under id ${eventId}: check it with get_event before trying again`;
    throw new GatewayError(error.kind, `${check}; ${error.message}`, true);
  }
  return `Event ${eventId} added.`;
}

async function patch(google: Session, eventId: string, event: StoredEvent, body: Event, sendUpdates: "all" | "none"): Promise<string> {
  await write(() => google.send("patchEvent", { id: eventId, query: { sendUpdates }, ifMatch: event.etag, body }));
  return `Event ${eventId} changed.`;
}

const ask = (eventId: string, event: StoredEvent, lines: string[], emailGuests = false): Ask => ({
  summary: summaryOf([...lines, emailGuests ? "Google will email the guests." : "No email is sent to guests."]),
  precondition: { eventId, etag: event.etag },
  emailGuests,
});

function describe(event: Event): string {
  const attendees = Array.isArray(event["attendees"]) ? (event["attendees"] as unknown[]) : [];
  const lines = [
    ["Title", text(event["summary"])],
    ["Start", startOf(event["start"])],
    ["End", startOf(event["end"])],
    ["Location", text(event["location"])],
    ["Organiser", text(fields(event["organizer"])["email"])],
    ["Guests", attendees.map((a) => text(fields(a)["email"])).join(", ")],
    ["Repeats", event["recurrence"] !== undefined || event["recurringEventId"] !== undefined ? "yes" : ""],
    ["Description", text(event["description"])],
  ].flatMap(([name, value]) => (value ? [`${name}: ${name === "Description" ? value : oneLine(value)}`] : []));
  const eventId = text(event["id"]);
  return `Event ${/^[A-Za-z0-9_-]+$/.test(eventId) ? eventId : "unknown"}:\n${quote(lines.join("\n"))}`;
}

const guestList = z.array(z.string().refine(bareAddress, "not a usable email address")).min(1).max(50);

const invitation = z
  .strictObject({ guests: guestList, eventId: id.optional(), ...details })
  .refine(
    ({ eventId, guests: _, ...rest }) => (eventId === undefined ? rest.title !== undefined && rest.start !== undefined : Object.values(rest).length === 0),
    "give an eventId to add guests to that event and nothing else, or title, start and end for a new event with guests",
  )
  .refine(timesFit, TIMES);

const unique = (guests: string[]) => [...new Map(guests.map((g) => [g.toLowerCase(), g])).values()];

async function invite(args: z.output<typeof invitation>, google: Session): Promise<Ask> {
  const guests = unique(args.guests);
  const who = `Guests to invite (${guests.length}): ${guests.join(", ")}`;
  if (args.eventId === undefined) {
    return {
      summary: summaryOf(["Add an event and invite people.", who, ...detailLines("Its ", args), ...guestRights({}), "Google will email the guests."]),
      emailGuests: true,
    };
  }
  const event = await readEvent(google, args.eventId);
  existingGuests(event);
  return ask(args.eventId, event, ["Invite people to an event.", who, ...eventLines(args.eventId, event), ...invitationLines(event)], true);
}

function existingGuests(event: Event): Event[] {
  const { attendees = [], attendeesOmitted = false } = event;
  if (!Array.isArray(attendees) || attendeesOmitted !== false) {
    throw new GatewayError("refused", "the event's guest list could not be read in full, so nothing was changed");
  }
  return attendees as Event[];
}

async function invited(args: z.output<typeof invitation>, google: Session, { precondition, emailGuests }: Approval): Promise<string> {
  const sendUpdates = emailGuests ? "all" : "none";
  const guests = unique(args.guests).map((email) => ({ email }));
  if (args.eventId === undefined) {
    if (precondition) throw new GatewayError("refused", "the approval is for an existing event, the call is for a new one");
    return insert(google, { ...eventBody(args), attendees: guests }, sendUpdates);
  }
  const event = await unchanged(google, args.eventId, precondition);
  const already = existingGuests(event);
  const known = new Set(already.map((a) => text(fields(a)["email"]).toLowerCase()));
  const attendees = [...already, ...guests.filter(({ email }) => !known.has(email.toLowerCase()))];
  return patch(google, args.eventId, event, { attendees }, sendUpdates);
}

const update = z
  .strictObject({ eventId: id, ...details })
  .refine(({ eventId: _, ...changes }) => Object.values(changes).length > 0, "give something to change")
  .refine(timesFit, TIMES);

const changeAsk = (eventId: string, event: StoredEvent, changes: Details, why: string[]) =>
  ask(eventId, event, ["Change an event.", ...why, ...eventLines(eventId, event), ...detailLines("New ", changes)]);

async function deletion({ eventId }: { eventId: string }, google: Session): Promise<Ask> {
  const event = await readEvent(google, eventId);
  return ask(eventId, event, ["Delete an event.", ...eventLines(eventId, event)]);
}

export const calendarTools: Tool[] = [
  tool(
    "list_events",
    "List events of your main calendar by start time. Give timeMin to skip past events.",
    z.strictObject({
      query: z.string().max(500).optional(),
      timeMin: z.iso.datetime({ offset: true }).optional(),
      timeMax: z.iso.datetime({ offset: true }).optional(),
      maxResults: z.int().min(1).max(100).optional(),
      pageToken: z
        .string()
        .regex(/^[A-Za-z0-9_=-]{1,2048}$/)
        .optional(),
    }),
    async ({ query, timeMin, timeMax, maxResults = 25, pageToken }, google) => {
      const found = await google.send("listEvents", {
        query: { q: query, timeMin, timeMax, maxResults, pageToken, singleEvents: "true", orderBy: "startTime" },
      });
      const items = Array.isArray(found["items"]) ? (found["items"] as unknown[]) : [];
      const next = text(found["nextPageToken"]);
      return [
        NOTICE,
        ...(items.length ? items.map((e) => describe(fields(e))) : [next ? "Nothing on this page." : "No events found."]),
        ...(/^[A-Za-z0-9_=-]+$/.test(next) ? [`More results: pageToken ${next}`] : []),
      ].join("\n");
    },
  ),
  tool("get_event", "Read one event.", z.strictObject({ eventId: id }), async ({ eventId }, google) => {
    return `${NOTICE}\n${describe(await google.send("getEvent", { id: eventId }))}`;
  }),
  tool(
    "add_event",
    "Add an event without guests. start and end are dates (all day, end not included) or times with an offset.",
    z.strictObject({ title, start: when, end: when, location, description }).refine(timesFit, TIMES),
    (args, google) => insert(google, eventBody(args), "none"),
  ),
  tool("invite_people", "Add a new event with guests, or invite guests to an existing event. The owner is asked first.", invitation, invite, {
    approved: invited,
    invites: true,
    hold: invite,
  }),
  tool(
    "update_event",
    "Move or change an event. Guests cannot be changed here.",
    update,
    async ({ eventId, ...changes }, google) => {
      const event = await readEvent(google, eventId);
      const timeOnly = Object.keys(changes).every((key) => key === "start" || key === "end");
      const why = needsOk(event, { timeOnly });
      if (why.length === 0) return patch(google, eventId, event, eventBody(changes, true), "none");
      return changeAsk(eventId, event, changes, [`Asking because ${why.join("; ")}.`]);
    },
    {
      hold: async ({ eventId, ...changes }, google) => changeAsk(eventId, await readEvent(google, eventId), changes, []),
      async approved({ eventId, ...changes }, google, { precondition }) {
        const event = await unchanged(google, eventId, precondition);
        return patch(google, eventId, event, eventBody(changes, true), "none");
      },
    },
  ),
  tool(
    "delete_event",
    "Delete an event. The owner is always asked first.",
    z.strictObject({ eventId: id }),
    deletion,
    {
      hold: deletion,
      async approved({ eventId }, google, { precondition }) {
        const event = await unchanged(google, eventId, precondition);
        await write(() => google.send("deleteEvent", { id: eventId, query: { sendUpdates: "none" }, ifMatch: event.etag }));
        return `Event ${eventId} deleted.`;
      },
    },
  ),
];
