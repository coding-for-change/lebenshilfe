import { useSyncExternalStore } from "react";
import { todayIsoBerlin } from "@/lib/dates";

// How often a page on screen re-reads the clock, so it moves on to a new day at
// midnight even when it can't reach the server.
const CHECK_INTERVAL_MS = 60_000;

// The clock gives no signal when the day changes. Re-read it when the page
// comes back into view (app switch, device unlock), gets focus, is restored
// from the back/forward cache, and once a minute.
function subscribe(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  window.addEventListener("pageshow", onChange);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
    window.removeEventListener("pageshow", onChange);
  };
}

function deviceTodayIso(): string {
  return todayIsoBerlin();
}

/**
 * Today's Berlin date (YYYY-MM-DD) on a page that may stay open for days, like
 * the time recording in the iOS home-screen app.
 *
 * `serverToday` is the date the server rendered the page with. AutoRefresh's
 * `router.refresh()` brings a new one, but only once the page is back in view
 * and reaches the server. The device clock is read as well (on every render
 * and on the events in `subscribe`), so the page also moves on to the new day
 * when it is offline. The later of the two dates wins: a device clock that is
 * behind never takes the page back to yesterday.
 */
export function useBerlinToday(serverToday: string): string {
  const deviceToday = useSyncExternalStore(
    subscribe,
    deviceTodayIso,
    // The server's date while hydrating, so the first render matches the HTML.
    () => serverToday,
  );
  return deviceToday > serverToday ? deviceToday : serverToday;
}
