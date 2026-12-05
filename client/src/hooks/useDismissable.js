import { useEffect } from 'react';

/**
 * Invokes onClose when a pointerdown lands outside both the trigger and the menu,
 * while the menu is open.
 * @param {boolean} open
 * @param {Function} onClose
 * @param {React.RefObject} buttonRef - The trigger element.
 * @param {React.RefObject} menuRef - The floating element.
 */
export function useOutsideClose(open, onClose, buttonRef, menuRef) {
  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (e) => {
      const inButton = buttonRef?.current?.contains(e.target);
      const inMenu = menuRef?.current?.contains(e.target);
      if (!inButton && !inMenu) onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open, onClose, buttonRef, menuRef]);
}

/**
 * Invokes onClose when Escape is pressed while open.
 * @param {boolean} open
 * @param {Function} onClose
 */
export function useEscapeClose(open, onClose) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);
}
