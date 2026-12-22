// v1.154.0 — a dialog that holds a form must not throw the form away on a stray click.
//
// REPORTED (Super Admin): "when I save a client its name sometimes disappears." Every admin form (contact, link, package,
// plan, feature switches) was a full-screen backdrop with `onClick={onClose}`. Dragging to select text in an input and
// letting go over the dark area, a click that lands just outside the card, or a double-click that was a hair too wide
// closed the dialog and dropped everything typed — the client "disappeared" before it was ever saved.
//
// The rule now: the backdrop closes the dialog only when (1) the press AND the release were both on the backdrop itself,
// and (2) nothing has been typed. The close button and Cancel still work; they ask first when there is something to lose.
import { useRef, type MouseEvent } from 'react';

export function confirmDiscard(dirty: boolean, say = 'Discard what you typed?'): boolean {
  if (!dirty) return true;
  try { return typeof window.confirm === 'function' ? window.confirm(say) : true; } catch { return true; }
}

export function useBackdropClose(dirty: boolean, onClose: () => void) {
  const pressedOnBackdrop = useRef(false);
  return {
    backdropProps: {
      onMouseDown: (e: MouseEvent) => { pressedOnBackdrop.current = e.target === e.currentTarget; },
      onClick: (e: MouseEvent) => {
        const deliberate = pressedOnBackdrop.current && e.target === e.currentTarget;
        pressedOnBackdrop.current = false;
        if (deliberate && !dirty) onClose();
      },
    },
    /** For the ✕ and Cancel buttons: closes at once when nothing was typed, asks first when something was. */
    requestClose: () => { if (confirmDiscard(dirty)) onClose(); },
  };
}
