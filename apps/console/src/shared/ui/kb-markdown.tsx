"use client";
// The Knowledge body on the shared markdown renderer (MessageResponse, static): headings, lists, tables and code come from it. This file adds the KB link
// rules (ported from the old console's kb-markdown, class c: rules only), heading ids that match [[x#Heading]] links, and the long-body cap with "Show raw".
import { isValidElement, useState, type AnchorHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn";
import { markdownComponents } from "./markdown/blocks";
import { MessageResponse } from "./message";
import { WorkIdChip } from "./work-id-chip";
import { workIdFromHref } from "./markdown/work-id-link";

/** href of an unresolved wikilink; the renderer shows it as a muted span, not a link. */
export const UNRESOLVED_HREF = "#kb-unresolved";

/** GitHub-style heading slug: lowercase, punctuation dropped (letters, digits, `_` and `-` kept), whitespace to `-`. May be "". */
export function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

/** Above this many characters the body is cut and "Show raw" shows all of it as plain text. */
export const BODY_CAP = 50_000;

const RAW_BUTTON = "inline-flex min-h-11 min-w-11 items-center rounded-md border border-neutral-500/30 px-3 text-sm text-inherit hover:bg-neutral-500/10";

/** Document styling: lists with markers outside, small bold section titles, inline code with a muted background. */
const DOC =
  "text-sm [&_ul]:list-outside [&_ol]:list-outside [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_li]:my-0.5 [&_p]:my-2 [&_ul_ul]:my-0.5 [&_ol_ol]:my-0.5 " +
  "[&_h2]:mt-5 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:tracking-normal [&_h2]:normal-case " +
  "[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold [&_h4]:mt-2 [&_h4]:mb-1 [&_h4]:font-medium " +
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:font-mono";

export interface KbMarkdownProps {
  text: string;
  /** What "Show raw" shows: the body as stored, before wikilinks were rewritten. Defaults to `text`. */
  raw?: string;
  /** An in-tab address that starts with "/" (not "//"): the page decides where it goes. */
  onLink?: (href: string) => void;
}

const LINK = "underline underline-offset-2";

/** One link by kind: work id chip, unresolved wikilink (muted), #fragment in place, /path in-tab, schemeless relative as text, http(s) and mailto in a new tab, any other scheme as text. */
function anchorFor(onLink?: (href: string) => void) {
  return function KbAnchor({ href, children }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }): ReactNode {
    const workId = workIdFromHref(href);
    if (workId) return <WorkIdChip id={workId} />;
    if (href === UNRESOLVED_HREF) {
      return (
        <span data-unresolved="true" title="No such entry" className="cursor-not-allowed text-muted-foreground underline decoration-dotted underline-offset-2">
          {children}
        </span>
      );
    }
    if (!href) return <span>{children}</span>;
    if (href.startsWith("#/"))
      return (
        <a href={href} className={LINK}>
          {children}
        </a>
      );
    if (href.startsWith("#")) {
      // A bare #fragment must not reach the hash router: scroll to the heading instead.
      return (
        <a
          href={href}
          className={LINK}
          onClick={(e) => {
            e.preventDefault();
            document.getElementById(href.slice(1))?.scrollIntoView?.();
          }}
        >
          {children}
        </a>
      );
    }
    if (href.startsWith("/") && !href.startsWith("//")) {
      return (
        <a
          href={href}
          className={LINK}
          onClick={(e) => {
            e.preventDefault();
            onLink?.(href);
          }}
        >
          {children}
        </a>
      );
    }
    if (!/^(https?|mailto):/i.test(href)) return <span>{children}</span>;
    return (
      <a href={href} target="_blank" rel="noreferrer noopener" className={LINK}>
        {children}
      </a>
    );
  };
}

/** Plain text of a React subtree (heading content), for slugging. */
function nodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement(node)) return nodeText((node.props as { children?: ReactNode }).children);
  return "";
}

/** Heading ids use the same slug as [[x#Heading]] links; a punctuation-only heading gets none. */
function heading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  const Heading = ({ children, node: _node, ...rest }: HTMLAttributes<HTMLHeadingElement> & { node?: unknown }): ReactNode => (
    <Tag {...rest} id={headingSlug(nodeText(children)) || undefined}>
      {children}
    </Tag>
  );
  Heading.displayName = Tag;
  return Heading;
}

const HEADINGS = { h1: heading("h1"), h2: heading("h2"), h3: heading("h3"), h4: heading("h4"), h5: heading("h5"), h6: heading("h6") };

export function KbMarkdown({ text, raw: rawText, onLink }: KbMarkdownProps): ReactNode {
  const [raw, setRaw] = useState(false);
  const big = text.length > BODY_CAP || (rawText ?? "").length > BODY_CAP;
  const shown = big ? text.slice(0, BODY_CAP) : text;
  if (raw) {
    return (
      <div className="flex flex-col items-start gap-1">
        <pre className="whitespace-pre-wrap break-words font-mono text-xs">{rawText ?? text}</pre>
        <button type="button" onClick={() => setRaw(false)} className={RAW_BUTTON}>
          Show formatted
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <MessageResponse mode="static" className={cn(DOC)} components={{ ...markdownComponents, ...HEADINGS, a: anchorFor(onLink) }}>
        {shown}
      </MessageResponse>
      {big ? (
        <div className="flex flex-col items-start gap-1 text-xs text-neutral-500">
          <p>This entry is long: showing the first {BODY_CAP.toLocaleString("en-US")} characters.</p>
          <button type="button" onClick={() => setRaw(true)} className={RAW_BUTTON}>
            Show raw
          </button>
        </div>
      ) : null}
    </div>
  );
}
