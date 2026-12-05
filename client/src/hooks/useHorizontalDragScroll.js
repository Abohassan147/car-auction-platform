import { useCallback, useRef } from 'react';

/**
 * Horizontal drag-to-scroll helper for mouse users.
 * Keeps click navigation intact by suppressing clicks only after a drag threshold is crossed.
 */
export default function useHorizontalDragScroll({ threshold = 5 } = {}) {
  const containerRef = useRef(null);
  const dragState = useRef({
    isDragging: false,
    startX: 0,
    scrollLeft: 0,
    hasMoved: false,
    suppressClick: false,
  });

  const endDrag = useCallback(() => {
    const state = dragState.current;
    if (!state.isDragging) return;
    state.isDragging = false;

    if (state.hasMoved) {
      state.suppressClick = true;
      state.hasMoved = false;
      // Release suppression after the pending click event in this interaction.
      requestAnimationFrame(() => {
        dragState.current.suppressClick = false;
      });
    }
  }, []);

  const onMouseDown = useCallback((e) => {
    if (e.button !== 0) return; // only left click drags
    const el = containerRef.current;
    if (!el) return;

    dragState.current = {
      ...dragState.current,
      isDragging: true,
      startX: e.clientX,
      scrollLeft: el.scrollLeft,
      hasMoved: false,
    };
  }, []);

  const onMouseMove = useCallback(
    (e) => {
      const state = dragState.current;
      if (!state.isDragging) return;
      const el = containerRef.current;
      if (!el) return;

      const deltaX = e.clientX - state.startX;
      if (!state.hasMoved && Math.abs(deltaX) > threshold) {
        state.hasMoved = true;
      }

      if (state.hasMoved) {
        e.preventDefault(); // avoid text selection while dragging
      }

      el.scrollLeft = state.scrollLeft - deltaX;
    },
    [threshold]
  );

  const onClickCapture = useCallback((e) => {
    if (dragState.current.suppressClick) {
      e.preventDefault();
      e.stopPropagation();
      dragState.current.suppressClick = false;
    }
  }, []);

  return {
    containerRef,
    onMouseDown,
    onMouseMove,
    onMouseUp: endDrag,
    onMouseLeave: endDrag,
    onClickCapture,
  };
}
