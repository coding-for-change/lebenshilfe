import * as React from "react";

const MOBILE_BREAKPOINT = 768;
const MOBILE_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

// The window's width is outside React, so the hook subscribes to it: the media
// query reports when the width crosses the breakpoint.
function subscribe(onChange: () => void): () => void {
  const mql = window.matchMedia(MOBILE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function isMobileWindow(): boolean {
  return window.innerWidth < MOBILE_BREAKPOINT;
}

// The server has no window: it renders the desktop layout, and so does the
// browser while it hydrates, so the first render matches the HTML. React then
// renders again with the window's width.
function isMobileOnServer(): boolean {
  return false;
}

export function useIsMobile() {
  return React.useSyncExternalStore(
    subscribe,
    isMobileWindow,
    isMobileOnServer,
  );
}
