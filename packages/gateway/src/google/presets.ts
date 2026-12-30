export type GmailChoice = "off" | "read" | "draft";
export type CalendarChoice = "off" | "read" | "move";

export interface GoogleChoice {
  gmail: GmailChoice;
  calendar: CalendarChoice;
}

export type StartingRule = "off" | "allow" | "ask_first";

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

export function googleStartingRules({ gmail, calendar }: GoogleChoice): Record<string, StartingRule> {
  const when = (chosen: boolean, rule: StartingRule = "allow"): StartingRule => (chosen ? rule : "off");
  const mail = when(gmail !== "off");
  const draft = when(gmail === "draft");
  const events = when(calendar !== "off");
  const move = when(calendar === "move");
  return {
    search_messages: mail,
    read_message: mail,
    read_thread: mail,
    list_drafts: mail,
    create_draft: draft,
    update_draft: draft,
    list_events: events,
    get_event: events,
    add_event: move,
    update_event: move,
    invite_people: when(calendar === "move", "ask_first"),
    delete_event: "off",
  };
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

export class WrongPermissions extends Error {
  readonly reason = "wrong_permissions";

  constructor(
    message: string,
    readonly missing: readonly string[] = [],
    readonly extra: readonly string[] = [],
  ) {
    super(message);
    this.name = "WrongPermissions";
  }
}

export function checkGrantedScopes(requested: readonly string[], granted: readonly string[] | undefined): void {
  if (!requested.length) throw new WrongPermissions("No permissions were asked for, so none can be checked.");
  if (!granted) throw new WrongPermissions("Google did not say which permissions it granted.", requested);
  const missing = [...new Set(requested)].filter((one) => !granted.includes(one));
  const extra = [...new Set(granted)].filter((one) => !requested.includes(one));
  if (!missing.length && !extra.length) return;
  const parts = [
    missing.length && `Google did not grant ${missing.join(", ")}. Sign in again and leave every box ticked.`,
    extra.length && `Google granted more than was asked: ${extra.join(", ")}. Remove this app at https://myaccount.google.com/permissions, then sign in again.`,
  ];
  throw new WrongPermissions(parts.filter(Boolean).join(" "), missing, extra);
}
