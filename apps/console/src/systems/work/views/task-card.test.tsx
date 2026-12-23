import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskCard, taskNodeView } from "./task-graph.tsx";

describe("taskNodeView", () => {
  it("labels, aria and classes per status", () => {
    const v = taskNodeView({ id: "x", title: "Do it", kind: "task", status: "building" });
    assert.equal(v.statusLabel, "In build");
    assert.equal(v.ariaLabel, "Do it (in build)");
    assert.match(v.cardClass, /border-sky-400/);
    const b = taskNodeView({ id: "y", title: "T", kind: "issue", status: "blocked" });
    assert.match(b.cardClass, /border-dashed/);
    assert.equal(taskNodeView({ id: "z", title: "T", kind: "task", status: "archived" }).statusLabel, "Archived");
  });
});

describe("TaskCard", () => {
  it("renders its status, the clamped title with a title attribute, and a check only when shipped; a button only when it can be selected", () => {
    const html = renderToStaticMarkup(
      <TaskCard view={taskNodeView({ id: "a", title: "A long title", kind: "spike", status: "shipped" })} onSelect={() => {}} />,
    );
    assert.match(html, /data-testid="task-node-a" data-status="shipped"/);
    assert.match(html, /role="button"/);
    assert.match(html, /title="A long title"/);
    assert.match(html, /data-check="true"/);
    assert.match(html, />spike</);
    const ready = renderToStaticMarkup(<TaskCard view={taskNodeView({ id: "r", title: "R", kind: "task", status: "ready" })} />);
    assert.doesNotMatch(ready, /data-check/);
    assert.doesNotMatch(ready, /role="button"/);
  });
});
