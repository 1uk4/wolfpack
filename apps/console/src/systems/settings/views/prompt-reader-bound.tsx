"use client";
// The shared prompt reader wired to Settings' save and reset mutations (If-Match with the etag the list loaded).
import type { PromptView } from "@wolfpack/protocol";
import type { ReactNode } from "react";
import { unwrap } from "../../../shared/query/hooks";
import { PromptReader } from "../../../shared/ui/prompt-reader";
import { useResetPrompt, useSavePrompt } from "../hooks";

export function SettingsPromptReader({ p, wolf, canEdit }: { p: PromptView; wolf: string; canEdit: boolean }): ReactNode {
  const save = useSavePrompt();
  const reset = useResetPrompt();
  return (
    <PromptReader
      p={p}
      canEdit={canEdit}
      onSave={(text) => unwrap(save.run({ name: wolf, id: p.id, text, etag: p.etag }))}
      onReset={() => unwrap(reset.run({ name: wolf, id: p.id, etag: p.etag }))}
    />
  );
}
