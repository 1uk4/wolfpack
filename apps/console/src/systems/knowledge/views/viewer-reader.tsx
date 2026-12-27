"use client";
// The KB entry as a body of the Thread viewer panel (TH-22.13): the reader without chrome; a wikilink pushes that entry on the stack. Registered in the "viewer.reader" slot.
import { useEffect, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { EntryView } from "./entry";

export function KbViewerReader({ id, onTitle, onOpen }: SlotProps["viewer.reader"]): ReactNode {
  useEffect(() => onTitle(id), [id, onTitle]);
  return <EntryView id={id} embedded onOpen={onOpen} />;
}
KbViewerReader.readerKinds = ["kb"] as const;
