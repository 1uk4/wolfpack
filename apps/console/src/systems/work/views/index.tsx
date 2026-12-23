"use client";
import type { ReactNode } from "react";
import { GroupSwitch, HeaderGroupSwitch } from "../../../shared/shell/group-tabs";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { tabOf } from "../model";
import { ApprovalsView } from "./approvals";
import { WorkDetailView } from "./detail";
import { WorkListView } from "./list";
import { WorkReader } from "./reader";

/**
 * The Work page. `#/work` is the table (`&workspace=<id>`), `#/work?id=<full id>` one item. The table has no title or tabs of its own: the pane
 * header names the page. `#/work?tab=approvals` (the Needs-you target) lists every pending request; on an item the request shows as a block.
 */
export function WorkPage(): ReactNode {
  const query = useHashQuery();
  const id = query.get("id");
  if (id) return <WorkDetailView id={id} />;
  const item = query.get("item");
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      {tabOf(query) === "approvals" ? (
        <>
          <HeaderGroupSwitch group="work" current="work" />
          <ApprovalsView />
        </>
      ) : (
        <WorkListView workspace={query.get("workspace")} lead={<GroupSwitch group="work" current="work" />} />
      )}
      {item ? <WorkReader key={item} id={item} /> : null}
    </section>
  );
}
