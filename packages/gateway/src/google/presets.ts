export type GmailChoice = "off" | "read" | "draft";
export type CalendarChoice = "off" | "read" | "move";

export interface GoogleChoice {
  gmail: GmailChoice;
  calendar: CalendarChoice;
}

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

const GMAIL_SCOPES: Record<GmailChoice, readonly string[]> = {
  off: [],
  read: [scope("gmail.readonly")],
  draft: [scope("gmail.readonly"), scope("gmail.drafts")],
};

const CALENDAR_SCOPES: Record<CalendarChoice, readonly string[]> = {
  off: [],
  read: [scope("calendar.events.owned.readonly")],
  move: [scope("calendar.events.owned")],
};

export function googleScopes({ gmail, calendar }: GoogleChoice): string[] {
  const scopes = [...GMAIL_SCOPES[gmail], ...CALENDAR_SCOPES[calendar]];
  if (!scopes.length) throw new Error("choose at least one of Gmail and Calendar");
  return scopes;
}

export function googleProvider(client: { id: string; secret: string }, choice: GoogleChoice) {
  return {
    issuer: "https://accounts.google.com",
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    revocationEndpoint: "https://oauth2.googleapis.com/revoke",
    client: { id: client.id, secret: client.secret },
    tokenAuthMethod: "client_secret_post" as const,
    issRequired: true,
    scopes: googleScopes(choice),
  };
}

export function googleScopesGranted(requested: readonly string[], granted: readonly string[] | undefined): boolean {
  if (!requested.length || !granted) return false;
  return requested.every((one) => granted.includes(one)) && granted.every((one) => requested.includes(one));
}
