import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KbMirror } from "./mirror.js";

type Entry = [domain: string, id: string, title: string, summary: string, body: string];

const FILLER =
  "This note explains how the system works and what to do when a change is needed. The data, model, page, file and setting are listed for the team. ";
const LONG = FILLER.repeat(12);

const ENTRIES: Entry[] = [
  [
    "shop",
    "kb-shop-or01",
    "Order data model",
    "Tables behind customer orders",
    "Each order row has items, a pickup time and a status. The model keeps history.",
  ],
  [
    "shop",
    "kb-shop-or02",
    "Customer data model",
    "Tables behind customer accounts",
    "A customer has an address book and a loyalty balance. The data model is versioned.",
  ],
  ["shop", "kb-shop-or03", "Inventory data model", "Stock tables for flour, sugar and packaging", "Stock moves are rows; the model never edits them."],
  [
    "shop",
    "kb-shop-mc04",
    "Model catalog",
    "Which recipe forecasting models may be picked",
    "The list lives in KNOWN_MODELS inside forecast-config.ts. Add a model there first.",
  ],
  [
    "shop",
    "kb-shop-pm05",
    "Payment refunds",
    "How a refund is issued and recorded",
    "A refund above the limit needs a second approval. Error E_REFUND_LIMIT is returned otherwise.",
  ],
  [
    "shop",
    "kb-shop-pm06",
    "Payment provider webhooks",
    "Incoming payment events",
    `Events arrive at /api/hooks/payments and are checked by signature. ${LONG}`,
  ],
  ["shop", "kb-shop-dl07", "Delivery zones", "Where the van goes and what it costs", "Postcodes map to zones; each zone has a fee and a cut-off time."],
  ["shop", "kb-shop-dl08", "Courier handover checklist", "Steps before a box leaves the shop", "Scan the label, check the allergen card, photograph the box."],
  [
    "shop",
    "kb-shop-al09",
    "Allergen labels",
    "Printing ingredient warnings",
    "The label printer reads allergen flags from the recipe. Sesame is flagged separately.",
  ],
  [
    "shop",
    "kb-shop-nt10",
    "Notification emails",
    "Messages sent when an order changes",
    "Templates live in the mail folder; the sender address is set in the settings page.",
  ],
  ["shop", "kb-shop-nt11", "Text message reminders", "Pickup reminders by SMS", "A reminder goes two hours before pickup unless the customer opted out."],
  [
    "shop",
    "kb-shop-se12",
    "Search on the product page",
    "Filtering cakes by name and tag",
    "Queries are matched against names and tags; results are sorted by popularity.",
  ],
  [
    "shop",
    "kb-shop-dp13",
    "Releasing the shop app",
    "Build, tag and roll out",
    "One version number for web and worker: releaseVersion in app.json, currently 0.9.0.",
  ],
  ["shop", "kb-shop-dp14", "Rolling back a release", "Return to the previous build", "Redeploy the last good tag, then clear the edge cache."],
  [
    "shop",
    "kb-shop-db15",
    "Database backups",
    "Nightly dumps and restore drill",
    "Dumps are kept thirty days. A restore drill runs monthly into a scratch database.",
  ],
  ["shop", "kb-shop-db16", "Schema migrations", "Changing tables safely", "Migrations run before the new code. Never drop a column in the same release."],
  ["shop", "kb-shop-au17", "Staff sign-in", "Accounts and roles for staff", "Staff use passkeys. The baker role cannot see payments."],
  ["shop", "kb-shop-au18", "Session timeout", "When a till signs itself out", "Idle tills lock after ten minutes; the setting is sessionIdleMinutes."],
  ["shop", "kb-shop-ts19", "Flaky tests", "What to do with an unreliable test", "Fix it or quarantine it with a date. The cache retry hides problems."],
  ["shop", "kb-shop-pf20", "Image caching", "Product photos and cache headers", "Photos are resized once and cached for a year under a hashed name."],
  ["shop", "kb-shop-gn21", "How we work with data", "General notes on data, models and pages", LONG],
  ["shop", "kb-shop-gn22", "Settings page notes", "What the settings page can change", LONG],
  [
    "home",
    "kb-home-gd01",
    "Tomato watering schedule",
    "How often the greenhouse gets water",
    "Morning watering, twice in a heatwave. Blossom end rot means uneven water.",
  ],
  ["home", "kb-home-gd02", "Seed storage", "Keeping seeds dry between seasons", "Paper envelopes in a tin with silica. Parsnip seed lasts one year only."],
  ["home", "kb-home-gd03", "Compost bins", "What goes in and when to turn", "Turn monthly. No cooked food. Woodchip balances grass cuttings."],
  ["home", "kb-home-gd04", "Pruning apple trees", "Winter cuts for the two apple trees", "Remove crossing branches in January."],
  ["home", "kb-home-ht05", "Boiler fault codes", "What the boiler display means", "F28 is ignition failure: check the gas valve, then reset once."],
  [
    "home",
    "kb-home-ht06",
    "Radiator bleeding",
    "Getting air out of radiators",
    "Open the bleed valve with the key until water appears, then check boiler pressure.",
  ],
  ["home", "kb-home-ht07", "Thermostat schedules", "Heating times by weekday", "Weekdays 06:30 and 17:00; weekends 08:00."],
  ["home", "kb-home-tr08", "Passport renewals", "Dates and what to send", "Renew nine months before expiry. Photos must be recent."],
  ["home", "kb-home-tr09", "Packing list for camping", "Tent, stove and the small things", "Spare pegs, mallet, head torch."],
  ["home", "kb-home-tr10", "Train booking habits", "When advance fares open", "Twelve weeks ahead. Split tickets on the northern leg."],
  ["home", "kb-home-ad11", "Insurance policies", "Home and contents cover", "Renewal in March; the excess is listed on the schedule."],
  ["home", "kb-home-ad12", "Tax return deadlines", "Dates for the yearly return", "Online filing closes end of January."],
  ["home", "kb-home-ad13", "Router setup", "Home network and guest wifi", "The guest network is isolated. Firmware file is router-fw-2.4.bin."],
  ["home", "kb-home-ad14", "Printer troubleshooting", "When the home printer is offline", "Power cycle, then re-add it by address."],
  ["home", "kb-home-ck15", "Sourdough starter", "Feeding and reviving", "Feed equal parts flour and water. Hooch on top means it is hungry."],
  ["home", "kb-home-ck16", "Stock from bones", "Slow cooker stock", "Twelve hours on low, skim once."],
  [
    "home",
    "kb-home-wk17",
    "Weekly review",
    "Sunday planning habit",
    "Clear the inbox, pick three things, note what slipped. Ticket work-home-Qp7 tracks the template.",
  ],
  ["home", "kb-home-wk18", "Filing paperwork", "Where papers go", LONG],
  ["shop", "kb-shop-cf23", "Configuration precedence", "Which file wins", "The local file overrides the shared one."],
  ["shop", "kb-shop-dw24", "Deployment windows", "When the shop app may go out", "Not on Saturdays."],
  ["home", "kb-home-ck19", "Fermentation times", "How long dough proves", "Overnight in the fridge."],
  ["shop", "kb-shop-op25", "Shop opening hours", "Weekday and weekend hours for the shop counter", "The counter closes early on the last day of the month."],
  ["shop", "kb-shop-op26", "Staff holiday requests", "How staff ask for time off", "Send the request to the manager two weeks before the first day."],
  ["shop", "kb-shop-op27", "Customer order pickup", "When a customer can collect an order", "Orders wait on the rack by the door until closing time."],
  ["shop", "kb-shop-op28", "Cleaning the shop ovens", "Daily and weekly oven cleaning for staff", "Let the oven cool, then brush out the crumbs."],
  [
    "shop",
    "kb-shop-op29",
    "Supplier contacts",
    "Who to ring",
    "The locksmith, the electrician, the freezer repair firm and the ribbon wholesaler are listed by the phone.",
  ],
  [
    "shop",
    "kb-shop-op30",
    "Incident log",
    "What went wrong and when",
    "The freezer thermometer alarm tripped in the heatwave, the awning tore and a courier dented the shutter.",
  ],
  [
    "home",
    "kb-home-hl20",
    "Summer holiday notes",
    "What to remember from last year",
    "The ferry was cancelled, the neighbour fed the cat, and the gazebo blew over near the greenhouse.",
  ],
  ["home", "kb-home-hl21", "Car service dates", "When the car is due a service", "Book the garage a month ahead. The spare key is in the dresser."],
  ["home", "kb-home-hl22", "House cleaning rota", "Who cleans which room each week", "Swap turns by writing on the fridge calendar."],
  ["shop", "kb-shop-au31", "Lost door fobs", "When a fob is revoked", "Tell the manager the same day."],
  ["shop", "kb-shop-pr32", "Price list", "How shelf prices are updated", "The owner signs off each change."],
  ["shop", "kb-shop-tm33", "Oven timer", "Setting the bake alarm", "Hold the dial until it beeps."],
];

type Case = [query: string, want: string, within?: number];
const CASES: Case[] = [
  ["model catalog", "kb-shop-mc04"],
  ["model catalog KNOWN_MODELS", "kb-shop-mc04"],
  ["where is the list of models we can pick for forecasting", "kb-shop-mc04"],
  ["inventory data model", "kb-shop-or03"],
  ["customer data model", "kb-shop-or02"],
  ["how do I issue a refund", "kb-shop-pm05"],
  ["what do we do when a test is unreliable", "kb-shop-ts19"],
  ["how often should the tomatoes get water", "kb-home-gd01"],
  ["radiator bleeding", "kb-home-ht06"],
  ["delivery zone fees", "kb-shop-dl07"],
  ["allergen label", "kb-shop-al09"],
  ["compost bin", "kb-home-gd03"],
  ["backup restore", "kb-shop-db15"],
  ["passports renewal", "kb-home-tr08"],
  ["sesame", "kb-shop-al09"],
  ["parsnip", "kb-home-gd02"],
  ["is there a note on the page about what happens to idle tills after the quarterly audit", "kb-shop-au18"],
  ["zeppelin warranty boiler ignition failure procedure", "kb-home-ht05"],
  ["forecast-config.ts", "kb-shop-mc04"],
  ["/api/hooks/payments", "kb-shop-pm06"],
  ["E_REFUND_LIMIT", "kb-shop-pm05"],
  ["sessionIdleMinutes setting", "kb-shop-au18"],
  ["releaseVersion 0.9.0 one version", "kb-shop-dp13"],
  ["0.9.0", "kb-shop-dp13"],
  ["router-fw-2.4.bin", "kb-home-ad13"],
  ["kb-home-ck15", "kb-home-ck15"],
  ["work-home-Qp7", "kb-home-wk17"],
  ["how to change a table schema safely", "kb-shop-db16"],
  ["payment events signature", "kb-shop-pm06"],
  ["the heating times", "kb-home-ht07"],
  ["config precedence", "kb-shop-cf23"],
  ["deploy window", "kb-shop-dw24"],
  ["ferment overnight", "kb-home-ck19"],
  ["config", "kb-shop-cf23"],
];

const LONG_CASES: Case[] = [
  ["staff holiday requests, then the freezer thermometer alarm, heatwave, torn awning and dented shutter", "kb-shop-op26"],
  ["shop opening hours, plus ferry cancelled, neighbour fed cat, gazebo blew over near greenhouse", "kb-shop-op25"],
  ["when can a customer collect an order if the courier dented the shutter", "kb-shop-op27"],
  ["car service dates, ring locksmith, electrician, freezer repair firm and ribbon wholesaler", "kb-home-hl21"],
  ["house cleaning rota, locksmith, electrician, freezer repair and ribbon wholesaler numbers", "kb-home-hl22"],
  ["oven cleaning for staff, ferry cancelled, neighbour fed cat, gazebo blew over last summer", "kb-shop-op28"],
  ["supplier contacts, ferry cancelled, neighbour fed cat, gazebo blew over near greenhouse", "kb-shop-op29"],
  ["tomato watering while away camping with spare pegs, mallet and head torch", "kb-home-gd01"],
  ["delivery zones for the van, freezer thermometer alarm tripped, heatwave, awning tore, courier dented shutter", "kb-shop-dl07"],
  ["database backups and restore drill, who to ring: locksmith, electrician, freezer firm, ribbon wholesaler", "kb-shop-db15"],
  ["thermostat heating schedules, freezer thermometer alarm, awning tore, courier dented shutter, what went wrong", "kb-home-ht07"],
  ["compost bins turning, locksmith, electrician, freezer repair firm, ribbon wholesaler by the phone", "kb-home-gd03"],
  ["where the spare key is kept, and the freezer thermometer alarm, torn awning and courier dented shutter", "kb-home-hl21", 10],
];

const FORM_CASES: Case[] = [
  ["revoke", "kb-shop-au31"],
  ["update", "kb-shop-pr32"],
  ["workerd", "kb-shop-dp13"],
];

function mirror(entries: readonly Entry[], root = mkdtempSync(join(tmpdir(), "kbr-"))): KbMirror {
  for (const [d, id, title, summary, body] of entries) {
    mkdirSync(join(root, d, "entries"), { recursive: true });
    writeFileSync(join(root, d, "entries", `${id}.md`), `---\ntitle: ${title}\nsummary: ${summary}\n---\n${body}\n`);
  }
  return new KbMirror(root, []);
}

const touch = (root: string) => {
  const later = new Date(Date.now() + 10_000);
  utimesSync(join(root, "d", "entries"), later, later);
};

const ids = async (m: KbMirror, query: string) => (await m.search(query)).map((e) => e.id);

describe("KbMirror.search ranking", () => {
  it.each([
    ["existing", CASES],
    ["long", LONG_CASES],
    ["word form", FORM_CASES],
  ])("finds the meant entry near the top for every made-up %s query", async (_, cases) => {
    const m = mirror(ENTRIES);
    const missed: string[] = [];
    for (const [query, want, within = 3] of cases) if (!(await ids(m, query)).slice(0, within).includes(want)) missed.push(query);
    expect(missed).toEqual([]);
  });

  it("ignores stop words unless the query has nothing else", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Where is the van", "", "x"],
      ["d", "kb-d-b", "Refunds", "", "x"],
    ]);
    expect(await ids(m, "where is the refund")).toEqual(["kb-d-b"]);
    expect(await ids(m, "where is the")).toEqual(["kb-d-a"]);
  });

  it("weighs a rare word above a common one, counted across all searched domains", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Model", "", "x"],
      ["d", "kb-d-b", "Sesame", "", "x"],
      ["e", "kb-e-a", "Model", "", "x"],
      ["e", "kb-e-b", "Model", "", "x"],
    ]);
    expect((await ids(m, "model sesame"))[0]).toBe("kb-d-b");
  });

  it("finds a longer word from its start, behind the whole word", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Printing", "Printing", "x"],
      ["d", "kb-d-b", "Print", "", "x"],
    ]);
    expect(await ids(m, "print")).toEqual(["kb-d-b", "kb-d-a"]);
    expect(await ids(m, "pri")).toEqual([]);
  });

  it("follows changed and removed entries after a mirror change", async () => {
    const root = mkdtempSync(join(tmpdir(), "kbr-"));
    const m = mirror(
      [
        ["d", "kb-d-a", "Walnut", "", "x"],
        ["d", "kb-d-b", "Hazel", "", "x"],
      ],
      root,
    );
    expect(await ids(m, "walnut hazel")).toEqual(["kb-d-a", "kb-d-b"]);
    mirror([["d", "kb-d-a", "Pecan", "", "x"]], root);
    rmSync(join(root, "d", "entries", "kb-d-b.md"));
    touch(root);
    expect(await ids(m, "pecan")).toEqual(["kb-d-a"]);
    expect(await ids(m, "walnut hazel")).toEqual([]);
  });

  it.each([
    ["cache", "caches"],
    ["batch", "batches"],
    ["box", "boxes"],
    ["query", "queries"],
    ["note", "notes"],
    ["release", "releases"],
    ["class", "classes"],
    ["status", "statuses"],
  ])("matches %s with %s in both directions", async (one, many) => {
    expect(await ids(mirror([["d", "kb-d-a", one, "", "x"]]), many)).toEqual(["kb-d-a"]);
    expect(await ids(mirror([["d", "kb-d-a", many, "", "x"]]), one)).toEqual(["kb-d-a"]);
  });

  it.each([
    ["revoke", "revoked"],
    ["test", "tested"],
    ["update", "updated"],
    ["worker", "workerd"],
    ["cache", "cached"],
    ["cached", "caches"],
  ])("matches the word forms %s and %s in both directions, behind the same word", async (one, other) => {
    for (const [query, form] of [
      [one, other],
      [other, one],
    ] as const) {
      const m = mirror([
        ["d", "kb-d-a", form, "", "x"],
        ["d", "kb-d-b", query, "", "x"],
      ]);
      expect(await ids(m, query)).toEqual(["kb-d-b", "kb-d-a"]);
    }
  });

  it("gives a field the best of a word and its form, not both", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Timed", "", "x"],
      ["d", "kb-d-b", "Time", "", "x"],
      ["d", "kb-d-c", "Time timed", "", "x"],
    ]);
    expect(await ids(m, "time")).toEqual(["kb-d-b", "kb-d-c", "kb-d-a"]);
  });

  it("counts the entries holding a word's forms in its rarity", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Time", "", "x"],
      ["d", "kb-d-b", "Mango", "", "x"],
      ...["kb-d-c", "kb-d-e", "kb-d-f"].map((id): Entry => ["d", id, "Note", "", "timed"]),
    ]);
    expect((await ids(m, "time mango"))[0]).toBe("kb-d-b");
  });

  it.each([
    ["note", "not"],
    ["plane", "plan"],
    ["state", "stats"],
    ["bee", "beer"],
    ["cod", "coder"],
    ["pow", "power"],
    ["off", "offer"],
    ["time", "timer"],
  ])("keeps %s and %s apart", async (one, other) => {
    expect(await ids(mirror([["d", "kb-d-a", one, "", "x"]]), other)).toEqual([]);
    expect(await ids(mirror([["d", "kb-d-a", other, "", "x"]]), one)).toEqual([]);
  });

  it.each([
    ["flow", "flower"],
    ["form", "former"],
    ["show", "shower"],
    ["work", "worker"],
  ])("does not take %s and %s for forms of one word", async (short, long) => {
    const m = mirror([
      ["d", "kb-d-a", "One", long, "x"],
      ["d", "kb-d-b", "Two", "", short],
    ]);
    expect(await ids(m, short)).toEqual(["kb-d-b", "kb-d-a"]);
    expect(await ids(mirror([["d", "kb-d-a", short, "", "x"]]), long)).toEqual([]);
  });

  it("matches a dotfile name as one substring", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Shell", "", "load .envrc first"],
      ["d", "kb-d-b", "Environment", "", "x"],
    ]);
    expect(await ids(m, ".env")).toEqual(["kb-d-a"]);
  });

  it("does not take e.g. or i.e. for an identifier", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Fruit", "", "e.g. a pear, i.e. fruit"],
      ["d", "kb-d-b", "Sesame", "", "x"],
    ]);
    expect(await ids(m, "e.g. sesame")).toEqual(["kb-d-b"]);
    expect(await ids(m, "i.e. sesame")).toEqual(["kb-d-b"]);
  });

  it("stops counting a removed entry in a word's rarity", async () => {
    const root = mkdtempSync(join(tmpdir(), "kbr-"));
    const m = mirror(
      [
        ["d", "kb-d-a", "Kiwi", "", "x"],
        ["d", "kb-d-b", "Mango", "", "x"],
        ["d", "kb-d-c", "One", "", "kiwi"],
        ["d", "kb-d-e", "Two", "", "mango"],
        ["d", "kb-d-f", "Three", "", "mango"],
        ["d", "kb-d-g", "Four", "", "mango"],
      ],
      root,
    );
    expect((await ids(m, "kiwi mango"))[0]).toBe("kb-d-a");
    for (const id of ["kb-d-e", "kb-d-f", "kb-d-g"]) rmSync(join(root, "d", "entries", `${id}.md`));
    touch(root);
    expect((await ids(m, "kiwi mango"))[0]).toBe("kb-d-b");
  });

  it("counts an added entry in a word's rarity", async () => {
    const root = mkdtempSync(join(tmpdir(), "kbr-"));
    const m = mirror(
      [
        ["d", "kb-d-a", "Kiwi", "", "x"],
        ["d", "kb-d-b", "Mango", "", "x"],
        ["d", "kb-d-c", "One", "", "mango"],
      ],
      root,
    );
    expect((await ids(m, "kiwi mango"))[0]).toBe("kb-d-a");
    mirror(
      [
        ["d", "kb-d-e", "Two", "", "kiwi"],
        ["d", "kb-d-f", "Three", "", "kiwi"],
        ["d", "kb-d-g", "Four", "", "kiwi"],
      ],
      root,
    );
    touch(root);
    expect((await ids(m, "kiwi mango"))[0]).toBe("kb-d-b");
  });

  it("boosts a title that holds the query's words as a phrase", async () => {
    const m = mirror([
      ["d", "kb-d-a", "Window pickup", "", "x"],
      ["d", "kb-d-b", "Pickup window", "", "x"],
    ]);
    expect(await ids(m, "pickup window")).toEqual(["kb-d-b", "kb-d-a"]);
  });

  it("ranks a title match over a summary match over a body match", async () => {
    const m = mirror([
      ["d", "kb-d-a", "One", "s", "plum"],
      ["d", "kb-d-b", "Two", "plum", "x"],
      ["d", "kb-d-c", "Plum", "", "x"],
    ]);
    expect(await ids(m, "plum")).toEqual(["kb-d-c", "kb-d-b", "kb-d-a"]);
  });

  it("ranks entries with too few of the words after the others, and returns nothing only when no word matches", async () => {
    const m = mirror([
      ["d", "kb-d-a", "One", "s", "apple pear"],
      ["d", "kb-d-b", "Quince", "", "x"],
    ]);
    expect(await ids(m, "apple pear plum quince")).toEqual(["kb-d-a", "kb-d-b"]);
    expect(await ids(m, "zeppelin")).toEqual([]);
  });

  it("shows an outside match in a section search only if it has enough of the words", async () => {
    const root = mkdtempSync(join(tmpdir(), "kbr-"));
    const m = mirror(
      [
        ["d", "kb-d-a", "One", "s", "apple pear"],
        ["d", "kb-d-b", "Quince", "", "x"],
        ["d", "kb-d-c", "Apple pear", "", "x"],
      ],
      root,
    );
    writeFileSync(join(root, "d", "_digest.json"), JSON.stringify({ sections: [{ sectionId: "sec-d-in", title: "In", entryIds: ["kb-d-a"] }] }));
    const { hits } = await m.searchSection("apple pear plum quince", "sec-d-in");
    expect(hits.map((h) => h.id)).toEqual(["kb-d-a", "kb-d-c"]);
  });
});
