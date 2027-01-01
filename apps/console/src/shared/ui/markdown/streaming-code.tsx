import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Block, useIsCodeFenceIncomplete, type BlockProps, type HighlightOptions } from "streamdown";
import { fenceTracker } from "./fences";
import { createCodeHighlighter, newGrowing, type Growing } from "./highlighter";

export const Running = createContext(false);

type OpenFence = { code: string; growing: Growing };

const bare = (code: string) => code.replace(/^[ \t>]+/gm, "").trimEnd();

function openFence(markdown: string): { code: string } | null {
  const inFence = fenceTracker();
  const isOpen = () => inFence("x");
  let opener: string | null = null;
  let body: string[] = [];
  for (const line of markdown.split("\n")) {
    const wasOpen = isOpen();
    inFence(line);
    if (wasOpen) body.push(line);
    else if (isOpen()) [opener, body] = [line, []];
    if (!isOpen()) opener = null;
  }
  return opener === null || /(`|~)\s*mermaid\b/.test(opener) ? null : { code: bare(body.join("\n")) };
}

const isOpenCode = (flag: unknown, code: string) => typeof flag === "object" && flag !== null && (flag as OpenFence).code === bare(code);

export function useIsOpenFence(code: string): boolean {
  return isOpenCode(useIsCodeFenceIncomplete(), code);
}

export const highlighter = createCodeHighlighter();

export function StreamingBlock(props: BlockProps) {
  const running = useContext(Running);
  const open = useMemo(() => (running ? openFence(props.content) : null), [running, props.content]);
  const [growing] = useState(newGrowing);
  useEffect(() => () => void (growing.wake = undefined), [growing, open]);
  useEffect(() => () => highlighter.release(growing), [growing]);
  const flag = useMemo(() => open && { ...open, growing }, [open, growing]);
  return <Block {...props} isIncomplete={(flag ?? false) as boolean} />;
}

export const streamingCode = {
  ...highlighter,
  highlight: (options: HighlightOptions, callback?: Parameters<typeof highlighter.highlight>[1]) => {
    const flag = (options as HighlightOptions & { isIncomplete?: unknown }).isIncomplete;
    return highlighter.highlight(options, callback, isOpenCode(flag, options.code) ? (flag as unknown as OpenFence).growing : undefined);
  },
};
