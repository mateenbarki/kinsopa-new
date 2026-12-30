import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';

/**
 * Pressed state for buttons and button-like links. Pointer, touch and the
 * keyboard (Enter or Space) all feed the same state, so a press reads the same
 * everywhere, and releasing anywhere on the page clears it again.
 */
export function usePressFeedback() {
  const [pressed, setPressed] = useState(false);
  const press = useCallback(() => setPressed(true), []);
  const release = useCallback(() => setPressed(false), []);

  useEffect(() => {
    if (!pressed) return;
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [pressed, release]);

  const isActivationKey = (event: KeyboardEvent<HTMLElement>) =>
    event.key === 'Enter' || event.key === ' ';

  return {
    pressed,
    handlers: {
      onPointerDown: press,
      onPointerUp: release,
      onPointerLeave: release,
      onBlur: release,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (isActivationKey(event)) press();
      },
      onKeyUp: (event: KeyboardEvent<HTMLElement>) => {
        if (isActivationKey(event)) release();
      },
    },
  };
}
