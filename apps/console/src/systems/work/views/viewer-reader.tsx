"use client";
// Work's bodies of the Thread viewer panel (TH-22.13): the item's detail view without page chrome (kind "work") and the graduation's
// details (kind "graduation"). Registered in the "viewer.reader" slot.
import { useEffect, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { WorkDetailView } from "./detail";
import { GraduationViewerReader } from "./graduation-viewer";

export function WorkViewerReader({ kind, id, onTitle, onOpen }: SlotProps["viewer.reader"]): ReactNode {
  if (kind === "graduation") return <GraduationViewerReader id={id} onTitle={onTitle} />;
  return <WorkItemReader id={id} onTitle={onTitle} onOpen={onOpen} />;
}

function WorkItemReader({ id, onTitle }: Pick<SlotProps["viewer.reader"], "id" | "onTitle" | "onOpen">): ReactNode {
  useEffect(() => onTitle(id), [id, onTitle]);
  return <WorkDetailView id={id} embedded />;
}
WorkViewerReader.readerKinds = ["work", "graduation"] as const;
