"use client";
// The Work item as a body of the Thread viewer panel (TH-22.13): the detail view without page chrome. Registered in the "viewer.reader" slot.
import { useEffect, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { WorkDetailView } from "./detail";

export function WorkViewerReader({ id, onTitle }: SlotProps["viewer.reader"]): ReactNode {
	useEffect(() => onTitle(id), [id, onTitle]);
	return <WorkDetailView id={id} embedded />;
}
WorkViewerReader.readerKind = "work";
