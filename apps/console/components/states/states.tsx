/**
 * Shared Loading, Empty and Error states for list views and panels. The look is
 * the one the console already used inline: a quiet muted line (text-xs, or
 * text-sm with size="sm"). Pass `className` for the surrounding spacing.
 * Loading is a polite status, Error an alert; Empty is plain text.
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type Size = "xs" | "sm" | "inherit";
type Tag = "p" | "div";

interface StateProps {
	children?: ReactNode;
	/** Text size: xs (default), sm, or inherit to keep the surrounding size. */
	size?: Size;
	/** Spacing and layout around the line. */
	className?: string;
	/** Element to render: p (default) or div. */
	as?: Tag;
	"data-testid"?: string;
}

const sizeClass = (size: Size | undefined) => (size === "sm" ? "text-sm" : size === "inherit" ? "" : "text-xs");

/** A loading line. Defaults to "Loading…". */
export function Loading({ children = "Loading…", size, className, as: Tag = "p", "data-testid": testId }: StateProps) {
	return (
		<Tag role="status" aria-live="polite" data-testid={testId} className={cn(sizeClass(size), "text-muted-foreground", className)}>
			{children}
		</Tag>
	);
}

/** An empty list or panel: say what is missing, in one plain line. */
export function Empty({ children, size, className, as: Tag = "p", "data-testid": testId }: StateProps) {
	return (
		<Tag data-testid={testId} className={cn(sizeClass(size), "text-muted-foreground", className)}>
			{children}
		</Tag>
	);
}

interface ErrorStateProps extends StateProps {
	/** Shows a Retry button (44px tap target) that calls this. Omit when retrying is not possible. */
	onRetry?: () => void;
	/** muted (default) matches the quiet inline errors; destructive for a form-level failure. */
	tone?: "muted" | "destructive";
}

/** A failure line, announced as an alert, with an optional Retry. */
export function ErrorState({ children, size, className, as: Tag = "p", tone = "muted", onRetry, "data-testid": testId }: ErrorStateProps) {
	return (
		<Tag role="alert" data-testid={testId} className={cn(sizeClass(size), tone === "destructive" ? "text-destructive" : "text-muted-foreground", className)}>
			{children}
			{onRetry && (
				<>
					{" "}
					<button type="button" onClick={onRetry} className="hit-area-row inline-flex items-center font-medium text-foreground underline underline-offset-2">
						Retry
					</button>
				</>
			)}
		</Tag>
	);
}
