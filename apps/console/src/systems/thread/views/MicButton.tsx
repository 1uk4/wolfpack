"use client";
// The composer's mic: starts dictation, stops it while it runs, and says so when no speech-to-text key is set.
import { MicIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import type { DictationPhase } from "../model/dictation";

export const KEYLESS_HINT = "Add a speech-to-text key in Settings";

export function MicButton({ phase, keyMissing, onToggle }: { phase: DictationPhase; keyMissing: boolean; onToggle(): void }): ReactNode {
	const live = phase === "connecting" || phase === "recording";
	return (
		<>
			<button
				type="button"
				data-testid="mic-button"
				aria-label={live ? "Stop dictation" : "Dictate"}
				aria-pressed={live}
				disabled={phase === "stopping"}
				onClick={onToggle}
				className={cn(
					"flex size-11 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 md:size-10",
					live ? "bg-accent text-foreground" : "text-muted-foreground",
				)}
			>
				<MicIcon className="size-5" />
			</button>
			{keyMissing && <span role="status" data-testid="mic-hint" className="text-xs text-muted-foreground">{KEYLESS_HINT}</span>}
		</>
	);
}
