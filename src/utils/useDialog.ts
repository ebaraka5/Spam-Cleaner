import { useEffect, useRef } from 'react';

/**
 * Keyboard and screen-reader behaviour for a modal dialog:
 * - moves focus into the dialog when it opens and back to where it was when it closes,
 * - closes on Escape (unless `canClose` is false, e.g. while a delete is running),
 * - keeps Tab / Shift+Tab inside the dialog.
 * Spread the returned props onto the dialog panel element.
 */
export function useDialog(isOpen: boolean, onClose: () => void, options: { canClose?: boolean; labelledBy: string }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const canCloseRef = useRef(options.canClose !== false);
  canCloseRef.current = options.canClose !== false;

  useEffect(() => {
    if (!isOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;

    const focusables = () =>
      panel
        ? Array.from(
            panel.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          ).filter((el) => el.offsetParent !== null)
        : [];

    // Focus the first control, or the panel itself if it has none.
    (focusables()[0] || panel)?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && canCloseRef.current) {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [isOpen]);

  return {
    ref: panelRef,
    role: 'dialog' as const,
    'aria-modal': true as const,
    'aria-labelledby': options.labelledBy,
    tabIndex: -1,
  };
}
