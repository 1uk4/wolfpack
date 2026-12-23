"use client";
import { ImageIcon, Loader2Icon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import type { Attachment } from "@wolfpack/protocol";
import { fetchedBlob, localBlob, type Chip } from "../model/attachments";
import { useBlobUrl } from "./use-blob-url";

function Thumb({ blob, name, compact }: { blob: Blob | undefined; name: string; compact?: boolean }): ReactNode {
  const url = useBlobUrl(blob);
  if (!url) return <ImageIcon className={compact ? "size-4 shrink-0 text-muted-foreground" : "size-5 shrink-0 text-muted-foreground"} aria-hidden />;
  // oxlint-disable-next-line @next/next/no-img-element -- a local blob: URL, nothing to optimise
  return <img src={url} alt={name} className={compact ? "size-4 shrink-0 rounded-sm object-cover" : "size-9 shrink-0 rounded object-cover"} />;
}

/** The pending images above the composer row: thumbnail, state, and a 44px remove button. */
export function AttachmentChips({
  items,
  onRemove,
  compact = false,
}: {
  items: readonly Chip[];
  onRemove: (key: string) => void;
  /** The chat bar's small chips: 24px tall, a 16px thumbnail, aligned with the text. */ compact?: boolean;
}): ReactNode {
  if (items.length === 0) return null;
  return (
    <div data-testid="attachment-chips" className={cn("flex flex-wrap gap-1.5", compact && "pr-1 pl-12")}>
      {items.map((c) => (
        <span
          key={c.key}
          data-testid="attachment-chip"
          data-status={c.status}
          className={cn(
            compact
              ? "flex h-6 items-center gap-1.5 rounded-md border bg-secondary pl-1 text-xs"
              : "flex items-center gap-1.5 rounded-md border bg-secondary pl-1.5 text-xs",
            c.status === "error" ? "max-w-96 border-destructive/50 text-destructive" : compact ? "max-w-40" : "max-w-56",
            c.status === "uploading" && "opacity-60",
          )}
        >
          {c.status === "uploading" ? (
            <Loader2Icon className={compact ? "size-4 shrink-0 animate-spin" : "size-5 shrink-0 animate-spin"} aria-hidden />
          ) : (
            <Thumb blob={c.blob} name={c.name} compact={compact} />
          )}
          <span className={c.status === "error" ? "break-words py-1" : "truncate"}>
            {c.status === "error" ? `${c.name}: ${c.error ?? "Upload failed."}` : c.name}
          </span>
          <button
            type="button"
            aria-label={`Remove ${c.name}`}
            onClick={() => onRemove(c.key)}
            className={cn(
              "relative flex shrink-0 items-center justify-center hover:text-foreground",
              compact ? "size-5 text-muted-foreground before:absolute before:-inset-3 before:content-['']" : "size-11",
            )}
          >
            <XIcon className={compact ? "size-3" : "size-4"} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** The thumbnails of a sent message. Bytes come from this page's own uploads, else from `read` (once per id); until then, or without `read`, the file name. */
export function SentAttachments({ items, read }: { items: readonly Attachment[]; read?: ((id: string) => Promise<Blob>) | undefined }): ReactNode {
  return (
    <div data-testid="message-attachments" className="flex flex-wrap gap-1.5">
      {items.map((a) => (
        <SentThumb key={a.id} attachment={a} read={read} />
      ))}
    </div>
  );
}

function SentThumb({ attachment, read }: { attachment: Attachment; read: ((id: string) => Promise<Blob>) | undefined }): ReactNode {
  const local = localBlob(attachment.id);
  const [remote, setRemote] = useState<Blob | undefined>(undefined);
  const { id, mimeType } = attachment;
  useEffect(() => {
    if (local || !read || !mimeType.startsWith("image/")) return;
    let live = true;
    fetchedBlob(id, read).then(
      (b) => {
        if (live) setRemote(b);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id, mimeType, local, read]);
  const url = useBlobUrl(local ?? remote);
  // Bytes the browser cannot decode (corrupt or mislabelled) fall back to the file chip rather than a broken image.
  const [broken, setBroken] = useState<string | null>(null);
  if (!url || broken === url) {
    return (
      <span data-testid="message-attachment" data-kind="chip" className="flex items-center gap-1.5 rounded-md border bg-secondary px-2 py-1 text-xs">
        <ImageIcon className="size-4 shrink-0" aria-hidden />
        <span className="max-w-48 truncate">{attachment.name}</span>
      </span>
    );
  }
  // oxlint-disable-next-line @next/next/no-img-element -- a local blob: URL
  return (
    <img
      data-testid="message-attachment"
      data-kind="thumb"
      src={url}
      alt={attachment.name}
      onError={() => setBroken(url)}
      className="max-h-40 max-w-48 rounded-md border object-cover"
    />
  );
}
