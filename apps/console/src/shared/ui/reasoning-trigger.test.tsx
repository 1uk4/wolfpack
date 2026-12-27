/** Seam: src/shared/ui/reasoning (ReasoningTrigger): the settled label is the agent's by default and can be named by the caller. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { Reasoning, ReasoningTrigger } = await import("./reasoning.tsx");

it("labels a settled trigger AGENT’S THINKING unless the caller names it", () => {
  const plain = renderToStaticMarkup(
    <Reasoning>
      <ReasoningTrigger />
    </Reasoning>,
  );
  assert.match(plain, /AGENT’S THINKING/);
  const named = renderToStaticMarkup(
    <Reasoning>
      <ReasoningTrigger label="YOUR THINKING" />
    </Reasoning>,
  );
  assert.match(named, /YOUR THINKING/);
  assert.doesNotMatch(named, /AGENT’S THINKING/);
});
