'use client';

import { useEffect } from 'react';

/**
 * Prevents a blinking text caret from appearing on non-editable content.
 *
 * Browsers show a caret anywhere on the page when "caret browsing" is on
 * (toggled with F7 in Chrome/Edge/Firefox). The caret is a collapsed
 * selection, so we clear any collapsed selection that is not inside an
 * editable element. Real text selections (non-collapsed) are left alone.
 */
function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return true;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

export function CaretGuard() {
  useEffect(() => {
    let pointerDown = false;

    const clearStrayCaret = () => {
      if (pointerDown) return; // don't interfere with drag-selection in progress
      if (isEditable(document.activeElement)) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return;
      const node = sel.anchorNode;
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      if (isEditable(el)) return;
      sel.removeAllRanges();
    };

    const onPointerDown = () => { pointerDown = true; };
    const onPointerUp = () => {
      pointerDown = false;
      // let the browser finish placing the selection first
      requestAnimationFrame(clearStrayCaret);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Try to stop F7 from toggling caret browsing (honoured by some browsers)
      if (e.key === 'F7') e.preventDefault();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', clearStrayCaret);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', clearStrayCaret);
    };
  }, []);

  return null;
}
