import { useEffect, useRef, useState } from 'react';

/**
 * Set on the canvas while the view moves: link lines are drawn solid then (styles.css). A browser dashes a whole path,
 * not just the part in view, and a link is a bezier across boards thousands of pixels long, so dashing every link again
 * at each pan or zoom step triples the canvas's raster work. At rest the dashes come back.
 */
export const MOVING_CLASS = 'view-moving';
/** No move for this long ends a move, also one that never sent its end (a wheel zoom, a drag cut short, a glide). */
export const MOVING_IDLE_MS = 200;

/** The class on `el` while the view moves, only while `hasLinks`; DOM-only, so no edge re-renders. */
export function viewMotion(el: () => Element | null, hasLinks: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ended = () => {
    clearTimeout(timer);
    timer = undefined;
    el()?.classList.remove(MOVING_CLASS);
  };
  return {
    moved() {
      const target = el();
      if (!target || !hasLinks()) return ended();
      target.classList.add(MOVING_CLASS);
      clearTimeout(timer);
      timer = setTimeout(ended, MOVING_IDLE_MS);
    },
    ended,
    dispose: ended,
  };
}

/** `viewMotion` for the canvas element `host`. */
export function useViewMotion(host: Element | null, hasLinks: boolean) {
  const hostRef = useRef(host);
  const linksRef = useRef(hasLinks);
  hostRef.current = host;
  linksRef.current = hasLinks;
  const [motion] = useState(() =>
    viewMotion(
      () => hostRef.current,
      () => linksRef.current,
    ),
  );
  useEffect(() => {
    if (!hasLinks) motion.ended();
  }, [motion, hasLinks]);
  useEffect(() => motion.dispose, [motion]);
  return motion;
}
