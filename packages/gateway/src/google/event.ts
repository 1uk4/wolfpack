import { z } from "zod";
import type { ApprovalRequest } from "../approval.js";
import { GatewayError } from "../errors.js";
import { GoogleStatus, type Session } from "./api.js";

export type Event = Record<string, unknown>;
export type StoredEvent = Event & { etag: string };

const ETAG = /^[\x20-\x7e]{1,256}$/;

export const when = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const fields = (value: unknown): Event => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Event) : {});

export const startOf = (value: unknown): string => text(fields(value)["dateTime"]) || text(fields(value)["date"]);

const changed = () => new GatewayError("refused", "the event changed, so nothing was done");

export async function readEvent(google: Session, eventId: string): Promise<StoredEvent> {
  const unreadable = (why: string, kind: GatewayError["kind"] = "refused") =>
    new GatewayError(kind, `the event could not be read, so nothing was changed: ${why}`);
  let event;
  try {
    event = await google.send("getEvent", { id: eventId });
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    throw unreadable(error.message, error.kind);
  }
  const etag = event["etag"];
  if (event["id"] !== eventId) throw unreadable("Google answered with something else");
  if (event["status"] === "cancelled") throw new GatewayError("refused", "the event is cancelled, so nothing was changed");
  if (typeof etag !== "string" || !ETAG.test(etag)) throw unreadable("it has no version to check the change against");
  return { ...event, etag };
}

export async function unchanged(google: Session, eventId: string, precondition: ApprovalRequest["precondition"]): Promise<StoredEvent> {
  if (precondition?.eventId !== eventId || !precondition.etag)
    throw new GatewayError("refused", "the approval does not say which version of this event it is for");
  const event = await readEvent(google, eventId);
  if (event.etag !== precondition.etag) throw changed();
  return event;
}

export async function write<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GoogleStatus && error.status === 412) throw changed();
    throw error;
  }
}
