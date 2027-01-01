import type { ServiceBlock } from "./connections.js";
/** What the owner chooses for a Google connection, carried as its address so the existing connection shapes hold it. */
export interface GoogleChoice {
  gmail: "off" | "read" | "draft";
  calendar: "off" | "read" | "move";
}

export const GOOGLE_GMAIL_ORIGIN = "https://gmail.googleapis.com";
const GMAIL_TOOLS = ["search_messages", "read_message", "read_thread", "list_drafts", "create_draft", "update_draft"];

/** A pack block on Gmail's own address, said as blocks on the Google connection: one for each Gmail tool it covers. */
export const googleBlocks = (blocks: ServiceBlock[]): ServiceBlock[] =>
  blocks.flatMap((b) =>
    b.service !== GOOGLE_GMAIL_ORIGIN ? [b] : GMAIL_TOOLS.filter((t) => b.tool === undefined || b.tool === t).map((tool) => ({ service: "google", tool })),
  );

export const GOOGLE_NO_PROJECT = "No Google project is saved on the hub";

export type GoogleStartingRule = "off" | "allow" | "ask";

export const googleConnectionUrl = ({ gmail, calendar }: GoogleChoice): string => `https://www.googleapis.com/?gmail=${gmail}&calendar=${calendar}`;

/** Only the exact text `googleConnectionUrl` makes, with at least one service on. */
export function parseGoogleUrl(url: string): GoogleChoice | undefined {
  const [, gmail, calendar] = /^https:\/\/www\.googleapis\.com\/\?gmail=(off|read|draft)&calendar=(off|read|move)$/.exec(url) ?? [];
  if (!gmail || !calendar || (gmail === "off" && calendar === "off")) return undefined;
  return { gmail: gmail as GoogleChoice["gmail"], calendar: calendar as GoogleChoice["calendar"] };
}

export function googleStartingRules({ gmail, calendar }: GoogleChoice): Record<string, GoogleStartingRule> {
  const when = (chosen: boolean, rule: GoogleStartingRule = "allow"): GoogleStartingRule => (chosen ? rule : "off");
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
    invite_people: when(calendar === "move", "ask"),
    delete_event: "off",
  };
}
