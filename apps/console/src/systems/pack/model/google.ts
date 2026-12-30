import type { Permissions } from "@wolfpack/protocol";

export const GMAIL_OPTIONS = [
  { value: "off", label: "Off", detail: "No email at all." },
  { value: "read", label: "Read only", detail: "Find and read your email and list drafts." },
  { value: "draft", label: "Read and draft", detail: "Also write drafts for you to check." },
] as const;

export const CALENDAR_OPTIONS = [
  { value: "off", label: "Off", detail: "No calendar at all." },
  { value: "read", label: "Read", detail: "See your events." },
  { value: "move", label: "Add and move events", detail: "Asks you before inviting anyone." },
] as const;

export interface GoogleChoice {
  gmail: (typeof GMAIL_OPTIONS)[number]["value"];
  calendar: (typeof CALENDAR_OPTIONS)[number]["value"];
}

export const canContinue = (c: GoogleChoice): boolean => c.gmail !== "off" || c.calendar !== "off";

export const GOOGLE_SETUP_URL = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";

export const GOOGLE_APIS = [
  { service: "gmail", name: "Gmail API", url: "https://console.cloud.google.com/apis/library/gmail.googleapis.com" },
  { service: "calendar", name: "Google Calendar API", url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" },
] as const;

export const GOOGLE_PERMISSIONS_URL = "https://myaccount.google.com/permissions";

/** What the wolf says when the hub sent it no Google project: the only sign of that case the console gets. */
export const GOOGLE_NO_PROJECT = "No Google project is saved on the hub";

const shortScope = (s: string) => s.replace("https://www.googleapis.com/auth/", "");

/** `null` when Google sent no list of what it granted. */
export function permissionDifference({ requested, granted }: Permissions): { missing: string[]; extra: string[] } | null {
  if (!granted) return null;
  return {
    missing: requested.filter((s) => !granted.includes(s)).map(shortScope),
    extra: granted.filter((s) => !requested.includes(s)).map(shortScope),
  };
}
