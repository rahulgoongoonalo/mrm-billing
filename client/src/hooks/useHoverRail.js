import { useCallback, useEffect, useRef, useState } from 'react';

// Desktop sidebar as a slim icon rail: a click on it opens it (that first
// click only opens, it does not also pick the icon under the mouse). It
// closes on a click anywhere else, on Esc, or after picking a page (call
// close()). Hovering does nothing. Phones keep the slide-in drawer.
export default function useHoverRail() {
  const [wide, setWide] = useState(false);
  const ref = useRef(null);

  const close = useCallback(() => setWide(false), []);

  useEffect(() => {
    if (!wide) return undefined;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setWide(false); };
    const esc = (e) => { if (e.key === 'Escape' && !ref.current?.querySelector('[aria-expanded="true"]')) setWide(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [wide]);

  return {
    close,
    railClass: `app-rail ${wide ? 'wide' : ''}`,
    railProps: {
      ref,
      onClickCapture: (e) => {
        // Only the slim desktop rail; the phone drawer is already full width.
        if (wide || !ref.current || ref.current.offsetWidth > 120) return;
        e.stopPropagation();
        e.preventDefault();
        setWide(true);
      },
    },
  };
}
