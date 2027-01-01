"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isCovered } from "../../../shared/viewer/cover";
import { findInMessages, stepMatch } from "../model/find";
import { applyFindHighlights, clearFindHighlights, findDomMatches, matchElement } from "../model/find-dom";
import { messageAnchorId } from "../model/anchors";
import type { ViewMessage } from "../model/view-types";

/**
 * Find in the thread: open state, query, the current match, and what the match needs (an open reasoning block, delivery block or tool group).
 * ⌘F / Ctrl+F opens it while the page is mounted. Only the loaded messages are searched.
 * `openRow` opens a tool row or group by the key the page keeps its state under.
 */
export function useThreadFind(messages: readonly ViewMessage[], openRow: (key: string) => void, standalone?: ReadonlySet<string>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openRowRef = useRef(openRow);
  openRowRef.current = openRow;

  const matches = useMemo(() => (open ? findInMessages(messages, query, standalone) : []), [open, messages, query, standalone]);
  const current = matches.length === 0 ? -1 : Math.min(index, matches.length - 1);
  const match = current >= 0 ? matches[current]! : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isCovered() && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setOpen(true);
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Open what holds the current match, then highlight and scroll once it is laid out.
  const messageId = match?.messageId;
  const ordinal = match?.ordinal;
  const container = match?.container ?? null;
  useEffect(() => {
    if (!open || query === "") {
      clearFindHighlights();
      return;
    }
    if (container && container.kind !== "tool") setRevealed((r) => (r.has(container.key) ? r : new Set(r).add(container.key)));
    if (container?.kind === "tool") container.keys.forEach((k) => openRowRef.current(k));
    const frame = requestAnimationFrame(() => {
      const all = findDomMatches(document, query);
      const msgEl = messageId ? document.getElementById(messageAnchorId(messageId)) : null;
      const inMessage = msgEl ? all.filter((m) => msgEl.contains(matchElement(m))) : [];
      const chosen = inMessage[ordinal ?? 0] ?? inMessage[0];
      applyFindHighlights(document, all, chosen ? all.indexOf(chosen) : -1);
      (chosen ? matchElement(chosen) : msgEl)?.scrollIntoView?.({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, query, messageId, ordinal, container, messages, revealed]);

  useEffect(() => () => clearFindHighlights(), []);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setIndex(0);
    clearFindHighlights();
  }, []);

  return {
    open,
    query,
    setQuery: (q: string) => {
      setQuery(q);
      setIndex(0);
    },
    count: matches.length,
    index: current,
    step: (dir: 1 | -1) => setIndex(stepMatch(current, matches.length, dir)),
    close,
    inputRef,
    openFind: () => setOpen(true),
    /** Reasoning and delivery blocks to show open, by key. */
    revealed,
  };
}
