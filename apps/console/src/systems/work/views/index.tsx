"use client";
import type { ReactNode } from "react";
import { GroupSwitch } from "../../../shared/shell/group-tabs";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { WorkDetailView } from "./detail";
import { WorkListView } from "./list";
import { WorkReader } from "./reader";

/**
 * The Work page. `#/work` is the table (`&workspace=<id>`), `#/work?id=<full id>` one item. The table has no title or tabs of its own: the pane
 * header names the page. Pending requests are listed on the Needs you page; on an item the request shows as a block.
 */
export function WorkPage(): ReactNode {
  const query = useHashQuery();
  const id = query.get("id");
  if (id) return <WorkDetailView id={id} />;
  const item = query.get("item");
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <WorkListView workspace={query.get("workspace")} lead={<GroupSwitch group="work" current="work" />} />
      {item ? <WorkReader key={item} id={item} /> : null}
    </section>
  );
}
