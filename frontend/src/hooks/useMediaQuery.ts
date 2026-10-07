import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether a media query matches, kept current as the window changes.
 *
 * It is for the few cases where a different thing is drawn, not the same
 * thing drawn differently: CSS cannot leave a component unmounted, and a
 * sidebar that is only hidden would still be a second copy of every link in
 * it. Everything else about the layout is CSS.
 *
 * @param fallback The answer where there is no `matchMedia` to ask.
 */
export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback,
  );
}

/** From this width up the sidebar is part of the page; below it, a drawer. 1024 px. */
export const WIDE_LAYOUT = '(min-width: 64rem)';
