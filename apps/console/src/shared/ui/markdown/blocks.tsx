import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { AlertTriangle, Check, Copy, Info, Lightbulb, MessageSquareWarning, OctagonAlert } from "lucide-react";
import { defaultComponents, extractTableDataFromElement, tableDataToMarkdown, type ExtraProps } from "streamdown";
import { cn } from "../cn";
import { WorkIdChip } from "../work-id-chip";
import { isFullWorkId, workIdFromHref } from "./work-id-link";

const isFence = (props: object): boolean => "data-block" in props;

type Tagged = { node?: { tagName?: string } };

/** The element's markdown tag: the hast tag Streamdown passes as `node`, else the raw element type. */
function markdownTag(el: ReactElement): string | undefined {
  return (el.props as Tagged).node?.tagName ?? (typeof el.type === "string" ? el.type : undefined);
}

/** Plain text of a React subtree (a code fence's source). */
export function fenceText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(fenceText).join("");
  if (isValidElement(children)) return fenceText((children.props as { children?: ReactNode }).children);
  return "";
}

// ─── Copy ────────────────────────────────────────────────────────────────────

/** Clipboard write; falls back to a hidden textarea and execCommand where the async API is missing or refused. */
export async function copyText(text: string): Promise<boolean> {
  try {
    const board = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (board?.writeText) {
      await board.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea route
  }
  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/**
 * A copy icon in the corner of its `group/md` block: hidden until that block is hovered (or the button is focused),
 * so only its own block lights up. The 44 px hit area comes from the padded pseudo-element.
 */
export function CopyCorner({ label, getText, className }: { label: string; getText: () => string; className?: string }) {
  const [done, setDone] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        if (await copyText(getText())) {
          setDone(true);
          reset.current = setTimeout(() => setDone(false), 1500);
        }
      }}
      className={cn(
        "absolute right-1 top-1 flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity before:absolute before:-inset-2.5 before:content-[''] hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100",
        className,
      )}
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

// ─── Code, table, math ───────────────────────────────────────────────────────

const DefaultCode = defaultComponents.code as (props: ComponentProps<"code"> & ExtraProps) => ReactNode;

/** Inline code keeps the house look (a full work id becomes a chip); a fence gets the hover copy corner. */
export function CodeSpan(props: ComponentProps<"code"> & ExtraProps) {
  const { children, className } = props;
  if (!isFence(props)) {
    if (typeof children === "string" && isFullWorkId(children.trim())) return <WorkIdChip id={children.trim()} />;
    return <code className={cn("rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em]", className)}>{children}</code>;
  }
  return (
    <div className="group/md relative my-4 min-w-0">
      <DefaultCode {...props} />
      <CopyCorner label="Copy code" getText={() => fenceText(children).replace(/\n$/, "")} />
    </div>
  );
}

function MarkdownTable(props: ComponentProps<"table"> & ExtraProps) {
  const { children, node: _node, className, ...rest } = props;
  const table = useRef<HTMLTableElement>(null);
  return (
    <div className="group/md relative my-4 min-w-0 max-w-full overflow-x-auto pr-8">
      <table ref={table} data-streamdown="table" className={cn("w-full border-collapse text-sm", className)} {...rest}>
        {children}
      </table>
      <CopyCorner label="Copy table as markdown" getText={() => (table.current ? tableDataToMarkdown(extractTableDataFromElement(table.current)) : "")} />
    </div>
  );
}

/** KaTeX display math gets a copy-TeX corner (the source rides in KaTeX's own annotation). Other spans pass through. */
function MarkdownSpan(props: ComponentProps<"span"> & ExtraProps) {
  const { children, node: _node, className, ...rest } = props;
  const holder = useRef<HTMLSpanElement>(null);
  if (!className?.split(" ").includes("katex-display")) {
    return (
      <span {...rest} className={className}>
        {children}
      </span>
    );
  }
  return (
    <span ref={holder} className="group/md relative my-2 block max-w-full overflow-x-auto pr-8">
      <span {...rest} className={className}>
        {children}
      </span>
      <CopyCorner label="Copy TeX" getText={() => holder.current?.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? ""} />
    </span>
  );
}

// ─── Alerts and quotes ───────────────────────────────────────────────────────

const ALERTS = {
  note: { label: "Note", icon: Info, tone: "border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  tip: { label: "Tip", icon: Lightbulb, tone: "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  important: { label: "Important", icon: MessageSquareWarning, tone: "border-violet-500/50 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  warning: { label: "Warning", icon: AlertTriangle, tone: "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  caution: { label: "Caution", icon: OctagonAlert, tone: "border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300" },
} as const;
type AlertKind = keyof typeof ALERTS;

const ALERT_MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*/i;

/** `[!NOTE]` at the start of a quote's first paragraph: the kind and the quote with the marker removed. */
export function parseAlertMarker(text: string): { kind: AlertKind; rest: string } | null {
  const m = ALERT_MARKER.exec(text);
  return m ? { kind: m[1]!.toLowerCase() as AlertKind, rest: text.slice(m[0].length) } : null;
}

const isBlank = (n: ReactNode) => (typeof n === "string" ? n.trim() === "" : n === null || n === undefined || n === false);

/** The quote's children with the marker removed, or null when the quote does not open with one. */
function stripAlertMarker(children: ReactNode): { kind: AlertKind; body: ReactNode[] } | null {
  const kids = Children.toArray(children);
  const at = kids.findIndex((k) => !isBlank(k as ReactNode));
  const first = kids[at];
  if (!isValidElement(first) || markdownTag(first) !== "p") return null;
  const inner = Children.toArray((first.props as { children?: ReactNode }).children);
  const lead = inner[0];
  if (typeof lead !== "string") {
    return null;
  }
  const parsed = parseAlertMarker(lead);
  if (!parsed) return null;
  const rest = [parsed.rest, ...inner.slice(1)];
  // The marker's own line break (a soft break after it) goes with it.
  const afterMarker = rest.findIndex((n) => !isBlank(n as ReactNode));
  const head = rest[afterMarker];
  if (parsed.rest === "" && isValidElement(head) && markdownTag(head) === "br") rest.splice(0, afterMarker + 1);
  const emptyParagraph = rest.every((n) => isBlank(n as ReactNode));
  const body = [
    ...kids.slice(0, at),
    ...(emptyParagraph ? [] : [cloneElement(first as ReactElement<{ children?: ReactNode }>, undefined, ...rest)]),
    ...kids.slice(at + 1),
  ];
  return { kind: parsed.kind, body };
}

function QuoteBlock(props: ComponentProps<"blockquote"> & ExtraProps) {
  const { children, node: _node, className, ...rest } = props;
  const alert = stripAlertMarker(children);
  if (alert) {
    const a = ALERTS[alert.kind];
    const Icon = a.icon;
    return (
      <div data-alert={alert.kind} role="note" className={cn("my-4 min-w-0 rounded-lg border-l-4 px-4 py-3", a.tone)}>
        <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide">
          <Icon className="size-3.5" />
          {a.label}
        </div>
        <div className="min-w-0 text-foreground">{alert.body}</div>
      </div>
    );
  }
  return (
    <blockquote className={cn("my-4 border-l-2 border-border pl-4 text-muted-foreground", className)} {...rest}>
      {children}
    </blockquote>
  );
}

// ─── Paragraphs (the Streamdown `p` override) ────────────────────────────────

/** Tags that may not live inside a <p> (HTML: only phrasing content may). */
const NON_PHRASING = new Set([
  "p",
  "div",
  "pre",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "blockquote",
  "hr",
  "section",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "figure",
  "details",
  "dl",
  "form",
  "fieldset",
]);

const InParagraph = createContext(false);

/** Does any direct child render a block element? (hast tag from props.node for
 *  Streamdown's wrapped components, the raw type for plain elements.) */
function hasBlockChild(children: ReactNode): boolean {
  return Children.toArray(children).some((c) => {
    if (!isValidElement(c)) return false;
    const tag = markdownTag(c);
    if (tag && NON_PHRASING.has(tag)) return true;
    return c.type === CodeSpan && "data-block" in (c.props as object);
  });
}

/** Paragraph that can never produce invalid <p> nesting. Raw HTML in message
 *  text (a prose mention like "use <p> or <div>" is parsed as real elements by
 *  Streamdown's rehype-raw) yields a <p> inside a <p>, or a <div>/<ul> inside
 *  one: React logs "<p> cannot be a descendant of <p>" and hydration breaks.
 *  So: a paragraph nested in a paragraph, or holding any block child, renders
 *  as a <div> with the same styling. Mirrors Streamdown's own unwrap of a
 *  lone image / code block. */
function MarkdownParagraph(props: ComponentProps<"p"> & ExtraProps) {
  const { children, node: _node, ...rest } = props;
  const nested = useContext(InParagraph);
  const kids = Children.toArray(children).filter((c) => c !== "");
  if (kids.length === 1 && isValidElement(kids[0])) {
    const tag = markdownTag(kids[0]);
    if (tag === "img" || (tag === "code" && "data-block" in (kids[0].props as object))) return <>{children}</>;
  }
  if (nested || hasBlockChild(children)) {
    return (
      <InParagraph.Provider value={true}>
        <div {...(rest as ComponentProps<"div">)}>{children}</div>
      </InParagraph.Provider>
    );
  }
  return (
    <InParagraph.Provider value={true}>
      <p {...rest}>{children}</p>
    </InParagraph.Provider>
  );
}

// ─── Links and images ────────────────────────────────────────────────────────

const EXTERNAL = /^(?:https?:)?\/\//i;

/** A rewritten work id becomes a chip; an external link opens in a new tab without an opener. */
function MarkdownLink(props: ComponentProps<"a"> & ExtraProps) {
  const { children, node: _node, href, className, ...rest } = props;
  const id = workIdFromHref(href);
  if (id) return <WorkIdChip id={id} />;
  const external = href !== undefined && EXTERNAL.test(href);
  return (
    <a
      href={href}
      data-streamdown="link"
      className={cn("wrap-anywhere font-medium text-primary underline", className)}
      {...rest}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

/** Remote images never auto-load: a markdown image is a plain link labelled with its alt text. */
function MarkdownImage(props: ComponentProps<"img"> & ExtraProps) {
  const { src, alt } = props;
  const href = typeof src === "string" && /^https?:\/\//i.test(src) ? src : undefined;
  const label = alt || href || "image";
  if (!href) return <span data-testid="blocked-image">{label}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="wrap-anywhere font-medium text-primary underline">
      {label}
    </a>
  );
}

export const markdownComponents = {
  p: MarkdownParagraph,
  a: MarkdownLink,
  code: CodeSpan,
  table: MarkdownTable,
  span: MarkdownSpan,
  blockquote: QuoteBlock,
  img: MarkdownImage,
};

// ─── Inert set: markdown inside buttons (card options) ───────────────────────
// A <button> may not contain interactive content, so links, fences, tables, math corners and images become plain,
// non-interactive elements. Option labels are INLINE markdown; the block overrides are a safety net.

function MarkdownInertLink(props: ComponentProps<"a"> & ExtraProps) {
  const { children, className, href } = props;
  const workId = workIdFromHref(href);
  if (workId) return <WorkIdChip id={workId} inert />;
  return (
    <span data-streamdown="inert-link" className={cn("underline underline-offset-2", className)} title={href}>
      {children}
    </span>
  );
}

function InertCode(props: ComponentProps<"code"> & ExtraProps) {
  const { children, className } = props;
  if (!isFence(props)) {
    if (typeof children === "string" && isFullWorkId(children.trim())) return <WorkIdChip id={children.trim()} inert />;
    return <code className={cn("rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em]", className)}>{children}</code>;
  }
  return <code className={cn("font-mono", className)}>{children}</code>;
}

function InertTable(props: ComponentProps<"table"> & ExtraProps) {
  const { children, node: _node, ...rest } = props;
  return (
    <table className="w-full border-collapse" data-streamdown="table" {...rest}>
      {children}
    </table>
  );
}

function InertSpan(props: ComponentProps<"span"> & ExtraProps) {
  const { children, node: _node, ...rest } = props;
  return <span {...rest}>{children}</span>;
}

/** Images: the alt text, no download or overlay buttons. */
export function InertImage(props: ComponentProps<"img"> & ExtraProps) {
  return <span data-streamdown="inert-image">{props.alt ?? ""}</span>;
}

const inertComponents = {
  ...markdownComponents,
  a: MarkdownInertLink,
  code: InertCode,
  table: InertTable,
  span: InertSpan,
  img: InertImage,
};

/** Every block element becomes a span: no <p>/<div> can land inside a <button> or a <p>. */
function inlineTag(name: string) {
  const C = (props: ComponentProps<"span"> & ExtraProps) => {
    const { children, node: _node, ...rest } = props;
    return (
      <span data-streamdown={name} {...rest}>
        {children}
      </span>
    );
  };
  C.displayName = `Inline(${name})`;
  return C;
}

const BLOCK_TAGS = [
  "p",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
] as const;

export const inlineMarkdownComponents = {
  ...inertComponents,
  ...Object.fromEntries(BLOCK_TAGS.map((t) => [t, inlineTag(t)])),
};
