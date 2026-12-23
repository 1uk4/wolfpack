/** Seam: src/shared/ui Reasoning rendered to static HTML: header wording, collapsed default, global toggle for late mounts. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Reasoning, ReasoningContent, ReasoningTrigger, toggleAllReasoning } from "./reasoning.tsx";

const block = (isStreaming: boolean) =>
  renderToStaticMarkup(
    <Reasoning isStreaming={isStreaming}>
      <ReasoningTrigger />
      <ReasoningContent>{"because"}</ReasoningContent>
    </Reasoning>,
  );

describe("Reasoning", () => {
  it("is collapsed by default and reads Thinking… with a spinner while streaming", () => {
    const html = block(true);
    assert.match(html, /data-state="closed"/);
    assert.match(html, /Thinking…/);
    assert.match(html, /role="status"/);
  });
  it("reads AGENT’S THINKING once the stream is over", () => {
    const html = block(false);
    assert.match(html, /AGENT’S THINKING/);
    assert.doesNotMatch(html, /Thinking…/);
  });
  it("a block that mounts after the global toggle starts in the last global state", () => {
    toggleAllReasoning();
    assert.match(block(false), /data-state="open"/);
    toggleAllReasoning();
    assert.match(block(false), /data-state="closed"/);
  });
});
