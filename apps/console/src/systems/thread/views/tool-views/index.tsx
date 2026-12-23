"use client";

import type { ComponentType } from "react";
import { parseToolView } from "../../model/tool-parse";
import type { ViewPart } from "../../model/view-types";
import { FindView } from "./find-view";
import { GrepView } from "./grep-view";
import { LsView } from "./ls-view";
import { ReadView } from "./read-view";

type ArtifactProps = { part: ViewPart };

const parseOf = (part: ViewPart) => parseToolView(part.type.slice("tool-".length), part.input, part.output);

/** One stable component, so a re-render of the thread keeps a card's "show more" state. */
function RichToolView({ part }: ArtifactProps) {
  const view = parseOf(part);
  switch (view?.kind) {
    case "read":
      return <ReadView view={view} />;
    case "ls":
      return <LsView view={view} />;
    case "find":
      return <FindView view={view} />;
    case "grep":
      return <GrepView view={view} />;
    default:
      return null;
  }
}

/**
 * ToolRow's `artifact` for a settled read, ls, find or grep call whose output parses.
 * undefined for anything else: the generic row then shows the raw output.
 */
export function richArtifact(part: ViewPart): { Renderer: ComponentType<ArtifactProps>; part: ViewPart } | undefined {
  if (part.state !== "output-available" || !parseOf(part)) return undefined;
  return { Renderer: RichToolView, part };
}
