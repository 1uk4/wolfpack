import { memo, type ComponentProps, type HTMLAttributes } from "react";
import { Block, Streamdown, defaultRehypePlugins, defaultRemarkPlugins, type MathPlugin } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { cn } from "./cn";
import { markdownComponents, inlineMarkdownComponents } from "./markdown/blocks";
import { escapeRawHtml } from "./markdown/escape-html";
import { transformMathDelimiters } from "./markdown/math";
import { linkifyWorkIds } from "./markdown/work-id-link";
import { remarkSoftBreaks } from "./markdown/soft-breaks";

export type MessageRole = "user" | "assistant";

/** One message row: a user's is right-aligned in a secondary bubble, an assistant's is unboxed. Both may shrink and wrap. */
export function Message({ className, from, ...props }: HTMLAttributes<HTMLDivElement> & { from: MessageRole }) {
  return (
    <div
      data-role={from}
      className={cn("group flex w-full min-w-0 max-w-full flex-col gap-2", from === "user" ? "is-user ml-auto justify-end" : "is-assistant", className)}
      {...props}
    />
  );
}

export function MessageContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex w-fit min-w-0 max-w-full flex-col gap-2 overflow-hidden text-sm [overflow-wrap:anywhere]",
        "group-[.is-user]:ml-auto group-[.is-user]:rounded-lg group-[.is-user]:bg-secondary group-[.is-user]:px-4 group-[.is-user]:py-3",
        "text-foreground",
        className,
      )}
      {...props}
    />
  );
}

// Plugins shared by every markdown surface: highlighted code, KaTeX with single-dollar text math, CJK-friendly parsing.
// Soft line breaks come from our own remark step (code, lists and tables keep theirs). The cast covers a types-only
// skew: @streamdown/code ships shiki@3 types while streamdown expects shiki@4.
const mathPlugin = createMathPlugin({ singleDollarTextMath: true });
export const markdownPlugins = {
  code,
  math: mathPlugin,
  cjk: { ...cjk, remarkPluginsAfter: [...cjk.remarkPluginsAfter, remarkSoftBreaks] },
} as unknown as NonNullable<ComponentProps<typeof Streamdown>["plugins"]>;

const prepare = (md: string) => linkifyWorkIds(transformMathDelimiters(escapeRawHtml(md)));

const sameResponse = (prev: ComponentProps<typeof Streamdown>, next: ComponentProps<typeof Streamdown>) => {
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
};

function ResponseBody({ className, children, ...rest }: ComponentProps<typeof Streamdown>) {
  const source = typeof children === "string" ? prepare(children) : children;
  return (
    <Streamdown
      {...rest}
      className={cn("wp-prose size-full min-w-0 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
      components={{ ...markdownComponents, ...rest.components }}
      plugins={markdownPlugins}
      controls={{ code: false, table: false, mermaid: false }}
      linkSafety={{ enabled: false }}
    >
      {source}
    </Streamdown>
  );
}

/** Markdown for a message: memoised on a shallow compare of every prop. */
export const MessageResponse = memo(ResponseBody, sameResponse);

// Markdown for text that sits INSIDE a <button> (card options), where HTML allows only phrasing content. Block renders
// without Streamdown's <div>/<p> wrapper, and the inert component set turns block and interactive elements into spans.
const INLINE_REMARK = [...Object.values(defaultRemarkPlugins), (mathPlugin as MathPlugin).remarkPlugin, remarkSoftBreaks];
const INLINE_REHYPE = [...Object.values(defaultRehypePlugins), (mathPlugin as MathPlugin).rehypePlugin];

export const InlineMarkdown = memo(({ children, className }: { children: string; className?: string }) => (
  <span className={cn("wp-prose", className)} data-testid="inline-md">
    <Block
      content={prepare(children)}
      index={0}
      isIncomplete={false}
      shouldParseIncompleteMarkdown={false}
      shouldNormalizeHtmlIndentation={false}
      components={inlineMarkdownComponents}
      remarkPlugins={INLINE_REMARK}
      rehypePlugins={INLINE_REHYPE}
    />
  </span>
));
InlineMarkdown.displayName = "InlineMarkdown";
