import { describe, expect, it } from "vitest";
import { ToolCallApprovalRequestSchema } from "./work-approvals.js";

const request = {
  id: "apr-1",
  kind: "tool_call",
  requestedBy: { wolf: "alpha" },
  requestedAt: "2026-01-02T00:00:00.000Z",
  preview: null,
  target: null,
  status: "pending",
  ask: {
    id: "ask-1",
    action: {
      wolf: "alpha",
      connectionId: "cn-1",
      service: "other",
      origin: "https://service.example",
      tool: "send",
      definitionHash: "sha256:0123456789abcdef",
      credentialGeneration: "g1",
      argsJson: "{}",
      summary: "",
      emailGuests: false,
    },
    digest: "a".repeat(64),
    state: "pending",
    filedAt: "2026-01-02T00:00:00.000Z",
    expiresAt: "2026-01-03T00:00:00.000Z",
  },
};

describe("a tool call approval from a helper", () => {
  it("names the Linux user, and refuses one that is not a user name", () => {
    expect(ToolCallApprovalRequestSchema.parse({ ...request, helperUser: "builder" }).helperUser).toBe("builder");
    expect(ToolCallApprovalRequestSchema.safeParse({ ...request, helperUser: "Not A User" }).success).toBe(false);
  });
});
