import { useCallback, useEffect, useRef, useState } from 'react';

// Desktop sidebar as a slim icon rail: it opens while the mouse is on it (or
// when it is clicked) and closes when the mouse leaves, on a click anywhere
// else, or after picking a page (call close()). It stays open while a
// menu inside it is open. Phones keep the slide-in drawer.
export default function useHoverRail() {
  const [wide, setWide] = useState(false);
  const ref = useRef(null);
  const timer = useRef(null);

  const widen = useCallback((on, wait) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setWide(on), wait);
  }, []);
  const close = useCallback(() => { clearTimeout(timer.current); setWide(false); }, []);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!wide) return undefined;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setWide(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [wide]);

  return {
    close,
    railClass: `app-rail ${wide ? 'wide' : ''}`,
    railProps: {
      ref,
      onMouseEnter: () => widen(true, 90),
      // stays open while a menu inside it (the portal switcher) is open;
      // a click elsewhere closes both
      onMouseLeave: () => { if (!ref.current?.querySelector('[aria-expanded="true"]')) widen(false, 220); },
      onClick: () => { if (!wide) widen(true, 0); },
    },
  };
}
