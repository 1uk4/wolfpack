/** Dev-only screenshot aid: localStorage "wolfpack.dev.queuedDemo" = 1..8 adds that many sample rows to the queued stack. Inert in production builds. */
import { rememberLocalBlob } from "../../systems/thread/model/attachments";
import type { QueuedRow } from "../../systems/thread/model/session";

/** Tiny inline SVG images (visible colour) the image samples attach, by attachment id. */
const DEMO_IMAGES: Record<string, string> = Object.fromEntries(
  [
    ["demo-img-1", "#e0625a", "#f4b860"],
    ["demo-img-2", "#4a90d9", "#6fcf97"],
    ["demo-img-3", "#8e6bd8", "#f2c94c"],
  ].map(([id, a, b]) => [
    id,
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="${a}"/><circle cx="64" cy="34" r="16" fill="${b}"/><path d="M0 96 40 50 70 80 96 60V96Z" fill="#00000040"/></svg>`,
  ]),
);
let seeded = false;
/** Put the sample images in the local blob map, once, only when samples are asked for. */
function seedDemoImages(): void {
  if (seeded) return;
  seeded = true;
  for (const [id, svg] of Object.entries(DEMO_IMAGES)) rememberLocalBlob(id, new Blob([svg], { type: "image/svg+xml" }));
}
const demoRef = (id: string, n: number) => ({ id, name: `screenshot-${n}.svg`, mimeType: "image/svg+xml", size: DEMO_IMAGES[id]!.length });

const SAMPLES: QueuedRow[] = [
  { id: "demo-1", kind: "message", text: "Also check whether orion finished the nightly sweep" },
  { id: "demo-2", kind: "answers", text: "Questionnaire answers", pages: 3 },
  { id: "demo-3", kind: "message", text: "Then summarise the open items as a list" },
  { id: "demo-4", kind: "message", text: "Rebase the feature branch once CI is green" },
  { id: "demo-5", kind: "message", text: "Ping me when the deploy to staging is done" },
  { id: "demo-6", kind: "message", text: "Archive the finished work items from last week" },
  { id: "demo-7", kind: "message", text: "", attachments: [demoRef("demo-img-1", 1), demoRef("demo-img-2", 2)] },
  { id: "demo-8", kind: "message", text: "Does this layout match the mockup?", attachments: [demoRef("demo-img-3", 3)] },
];

/** Demo rows the × removed this page load (memory only). */
const dismissed = new Set<string>();

/** Remove one demo row locally (dev-only; the × on a demo message row). */
export function dismissQueuedDemo(id: string): void {
  dismissed.add(id);
}

/** The sample rows for the stored count; [] when unset, out of range, or in production. */
export function queuedDemoRows(): QueuedRow[] {
  if (process.env.NODE_ENV === "production") return [];
  try {
    const count = (key: string, max: number) => {
      const n = Number(globalThis.localStorage?.getItem(key));
      return Number.isInteger(n) && n >= 1 && n <= max ? n : 0;
    };
    const n = count("wolfpack.dev.queuedDemo", 8);
    if (n) seedDemoImages();
    return SAMPLES.slice(0, n)
      .map((r) => (r.kind === "message" ? { ...r, removable: true } : r))
      .filter((r) => !dismissed.has(r.id));
  } catch {
    return [];
  }
}
