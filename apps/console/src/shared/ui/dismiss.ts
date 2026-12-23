const stack: Array<() => void> = [];
let listening = false;

function onKeyDown(e: KeyboardEvent): void {
  const top = stack[stack.length - 1];
  if (e.key !== "Escape" || !top) return;
  e.stopPropagation();
  top();
}

/** Register an Esc handler on top of the stack; only the topmost layer hears Esc. Returns the pop function. */
export function pushEscLayer(handler: () => void): () => void {
  if (!listening) {
    document.addEventListener("keydown", onKeyDown);
    listening = true;
  }
  stack.push(handler);
  return () => {
    const i = stack.lastIndexOf(handler);
    if (i >= 0) stack.splice(i, 1);
    if (stack.length === 0 && listening) {
      document.removeEventListener("keydown", onKeyDown);
      listening = false;
    }
  };
}

interface ScrimEvent {
  target: unknown;
  currentTarget: unknown;
}

/**
 * Props for a scrim element: dismiss only when pointerdown, pointerup and click all land on the scrim itself,
 * so a drag that starts inside a sheet and ends on the scrim never closes it.
 */
export function backdropDismiss(onDismiss: () => void): {
  onPointerDown: (e: ScrimEvent) => void;
  onPointerUp: (e: ScrimEvent) => void;
  onClick: (e: ScrimEvent) => void;
} {
  let downOn = false;
  let upOn = false;
  const hit = (e: ScrimEvent) => e.target === e.currentTarget;
  return {
    onPointerDown: (e) => {
      downOn = hit(e);
      upOn = false;
    },
    onPointerUp: (e) => {
      upOn = hit(e);
    },
    onClick: (e) => {
      const ok = downOn && upOn && hit(e);
      downOn = false;
      upOn = false;
      if (ok) onDismiss();
    },
  };
}
