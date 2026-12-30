import { fields, type Event } from "./event.js";

const absentOrEmpty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0);

export function needsOk(event: Event, { timeOnly }: { timeOnly: boolean }): string[] {
  const conference = event["conferenceData"];
  const checks: [boolean, string][] = [
    [absentOrEmpty(event["attendees"]), "it has guests"],
    [event["attendeesOmitted"] === undefined || event["attendeesOmitted"] === false, "its guest list is not complete"],
    [fields(event["organizer"])["self"] === true, "you are not shown as its organiser"],
    [["recurrence", "recurringEventId", "originalStartTime"].every((key) => event[key] === undefined), "it is part of a repeating series"],
    [event["eventType"] === "default", "it is a special kind of event"],
    [event["status"] === "confirmed" || event["status"] === "tentative", "its status is not a normal one"],
    [event["attachments"] === undefined || Array.isArray(event["attachments"]), "its attachments could not be checked"],
    [conference === undefined || Object.keys(fields(conference)).length > 0, "its video call could not be checked"],
    [timeOnly || (absentOrEmpty(event["attachments"]) && conference === undefined && event["hangoutLink"] === undefined), "it has attachments or a video call"],
  ];
  return checks.filter(([safe]) => !safe).map(([, why]) => why);
}
