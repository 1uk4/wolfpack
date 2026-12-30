import { describe, expect, it } from "vitest";
import { fakeGoogle } from "../__fixtures__/fake-google.js";
import { guarded } from "./api.js";

const DRAFTS = "https://gmail.googleapis.com/gmail/v1/users/me/drafts";

describe("the request allowlist", () => {
  it("lets PUT through only to one draft", async () => {
    const fake = fakeGoogle();
    const put = (url: string) => guarded(fake.http)({ method: "PUT", url, maxResponseBytes: 1000, timeoutMs: 1000 });
    for (const url of [
      DRAFTS,
      `${DRAFTS}/`,
      `${DRAFTS}/send`,
      `${DRAFTS}/r1/send`,
      `${DRAFTS}/r1?sendUpdates=all`,
      `${DRAFTS}/r1?`,
      `${DRAFTS}/r1#x`,
      `${DRAFTS}/r1/../send`,
      `${DRAFTS}/a%2Fsend`,
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/m1",
      "https://gmail.googleapis.com/gmail/v1/users/me/threads/t1",
      "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs",
      "https://gmail.googleapis.com/gmail/v1/users/other@example.com/drafts/r1",
      "https://www.googleapis.com/gmail/v1/users/me/drafts/r1",
      "https://www.googleapis.com/calendar/v3/calendars/primary/events/e1",
      "https://gmail.googleapis.com.example.com/gmail/v1/users/me/drafts/r1",
      "https://user@gmail.googleapis.com/gmail/v1/users/me/drafts/r1",
      "http://gmail.googleapis.com/gmail/v1/users/me/drafts/r1",
    ]) {
      await expect(put(url), url).rejects.toMatchObject({ kind: "refused", sent: false });
    }
    expect(fake.requests).toEqual([]);
    await put(`${DRAFTS}/r1`);
    expect(fake.requests).toHaveLength(1);
  });
});
