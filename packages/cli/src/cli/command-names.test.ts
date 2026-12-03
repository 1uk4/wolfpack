import { COMMAND_KINDS } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "./table.js";

const summary = (group: string, verb: string) => COMMANDS.find((c) => c.group === group && c.verb === verb)?.summary ?? "";

describe("machine command names in the F3 table (work-wolfpack-hsWKiSN)", () => {
  it("the verbs that reach a machine name the workerd command kind they send, and workerd handles that kind", () => {
    const wire = { logs: ["machine", "logs", "logs.fetch"], restart: ["wolf", "restart", "wolves.restart"] } as const;
    for (const [group, verb, kind] of Object.values(wire)) {
      expect(summary(group, verb)).toContain(kind);
      expect(COMMAND_KINDS).toContain(kind);
    }
  });

  it("every kind the CLI sends over the channel (rotate, update.apply, update.rollback too) is a kind the protocol and workerd accept", () => {
    for (const kind of ["rotate", "update.apply", "update.rollback", "logs.fetch", "wolves.restart"]) expect(COMMAND_KINDS).toContain(kind);
  });
});
