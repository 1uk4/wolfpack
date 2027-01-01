"use client";
// A fenced `mermaid` block in the transcript, drawn inline; the transcript parses it as it arrives.
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Maximize2 } from "lucide-react";
import type { ExtraProps } from "streamdown";
import { BrailleSpinner } from "../../../../shared/ui/braille-spinner";
import { CodeSpan, fenceText } from "../../../../shared/ui/markdown/blocks";
import { useIsOpenFence } from "../../../../shared/ui/markdown/streaming-code";
import { naturalSizeOf } from "../../model/pan-zoom";
import { useOpenDiagram } from "./diagram-context";
import { renderMermaid } from "./mermaid-render";
import { MermaidError } from "./mermaid-error";

type Outcome = { source: string; svg: string } | { source: string; error: string };

export function MermaidBlock({ source, streaming = false }: { source: string; streaming?: boolean }): ReactNode {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const openDiagram = useOpenDiagram();
  useEffect(() => {
    if (streaming) return;
    let current = true;
    renderMermaid(source).then(
      (svg) => {
        if (current) setOutcome({ source, svg });
      },
      (err: unknown) => {
        if (current) setOutcome({ source, error: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      current = false;
    };
  }, [source, streaming, attempt]);
  // A result for an older source is never shown.
  const mine = outcome && outcome.source === source && !streaming ? outcome : null;
  if (!mine) {
    return (
      <div data-testid="mermaid-pending" role="status" aria-busy="true" className="my-4 flex min-h-11 items-center justify-center text-muted-foreground">
        <BrailleSpinner label="Rendering diagram" />
      </div>
    );
  }
  if ("error" in mine)
    return (
      <MermaidError
        source={source}
        error={mine.error}
        retry={() => {
          setOutcome(null);
          setAttempt((n) => n + 1);
        }}
        className="my-4"
      />
    );
  return (
    <div className="group/md relative my-4 flex min-w-0 justify-center">
      <div
        data-testid="mermaid-svg"
        className="min-w-0 w-full [&>svg]:h-auto [&>svg]:max-w-full"
        style={{ maxWidth: naturalSizeOf(mine.svg).w }}
        dangerouslySetInnerHTML={{ __html: mine.svg }}
      />
      {openDiagram && (
        <button
          type="button"
          aria-label="Expand diagram"
          title="Open full-screen"
          onClick={() => openDiagram(source)}
          className="absolute right-0 top-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Maximize2 className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** The transcript's `code` renderer: a mermaid fence becomes a diagram, everything else keeps the shared look. */
export function TranscriptCode(props: ComponentProps<"code"> & ExtraProps): ReactNode {
  const source = fenceText(props.children).replace(/\n$/, "");
  const streaming = useIsOpenFence(source);
  if ("data-block" in props && /language-mermaid/.test(props.className ?? "")) {
    return <MermaidBlock source={source} streaming={streaming} />;
  }
  return <CodeSpan {...props} />;
}
