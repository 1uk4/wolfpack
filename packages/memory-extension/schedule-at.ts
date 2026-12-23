import { ScheduleSchema } from "@wolfpack/protocol";

const LOCAL = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

/** The machine's zone: TZ when set, else the system zone. */
function machineZone(): string {
  return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Offset (minutes east of UTC) of `zone` at the instant `ms`. */
function offsetMinutes(zone: string, ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const p = (t: string) => Number(parts.find((x) => x.type === t)!.value);
  return Math.round((Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute"), p("second")) - ms) / 60_000);
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The tool's `scheduledFor` as the route's `at`: "YYYY-MM-DD HH:MM" is local time in the machine zone; an ISO value must carry
 * its own zone (a zone-less one is refused). Returns the ISO string with offset, or an error message for the model.
 */
export function scheduledForToAt(input: string): { at: string } | { error: string } {
  const m = LOCAL.exec(input);
  let at: string;
  if (m) {
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    const wall = Date.UTC(y, mo - 1, d, h, mi);
    const back = new Date(wall); // a date that rolled over (Feb 31, hour 25) is not the one asked for
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || back.getUTCHours() !== h || back.getUTCMinutes() !== mi) {
      return { error: `scheduledFor '${input}' is not a real calendar date and time. Use 'YYYY-MM-DD HH:MM' with a date that exists.` };
    }
    const zone = machineZone();
    let off = offsetMinutes(zone, wall);
    off = offsetMinutes(zone, wall - off * 60_000); // settle across a daylight-saving change
    const sign = off < 0 ? "-" : "+";
    at = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  } else {
    at = input;
  }
  if (!ScheduleSchema.shape.at.safeParse(at).success) {
    return {
      error: `scheduledFor must be 'YYYY-MM-DD HH:MM' (local time) or an ISO 8601 time with a zone offset such as 2026-11-01T09:00:00+02:00; a time with no zone is refused. Got '${input}'.`,
    };
  }
  return { at };
}
