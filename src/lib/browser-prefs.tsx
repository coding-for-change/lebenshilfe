"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

// Small settings of the screen that this browser remembers for the signed-in
// user, such as which hours the calendar shows (decided by the developer
// 2026-12-24).
// - Stored in localStorage under the user's id, so the next person who signs
//   in on the same browser starts with their own.
// - Removed on signing out (`clearBrowserPrefs`, called by `signOutOfApp`).
// - Only settings of the screen: never personal data, names or health data.
// - Without a signed-in user (no BrowserPrefsProvider), or when the browser
//   refuses storage, a setting lasts only while the screen is open.

const PREFIX = "lebenshilfe:";
/** Tells the hooks of this tab that a setting changed ("storage" doesn't). */
const CHANGE_EVENT = "lebenshilfe:prefs-changed";

const UserIdContext = createContext<string | null>(null);

/** Gives the settings below it the signed-in user's id. */
export function BrowserPrefsProvider({
  userId,
  children,
}: {
  userId: string;
  children: ReactNode;
}) {
  return (
    <UserIdContext.Provider value={userId}>{children}</UserIdContext.Provider>
  );
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function read(key: string | null): string | null {
  if (key === null) return null;
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/**
 * A setting `name` of the signed-in user, and its setter. `parse` turns the
 * stored JSON back into the setting, or null for anything it doesn't accept
 * (then `fallback` applies). Pass constants for `fallback` and `parse`.
 */
export function useBrowserPref<T>(
  name: string,
  fallback: T,
  parse: (stored: unknown) => T | null,
): [T, (next: T) => void] {
  const userId = useContext(UserIdContext);
  const key = userId === null ? null : `${PREFIX}${userId}:${name}`;
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  // Used when nothing is stored, or storage isn't possible.
  const [local, setLocal] = useState<T | null>(null);
  const stored = useMemo(() => {
    if (raw === null) return null;
    try {
      return parse(JSON.parse(raw));
    } catch {
      return null;
    }
  }, [raw, parse]);
  const set = useCallback(
    (next: T) => {
      setLocal(next);
      if (key === null) return;
      try {
        storage()?.setItem(key, JSON.stringify(next));
      } catch {
        // Full or refused: the setting lasts while the screen is open.
      }
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [key],
  );
  return [stored ?? local ?? fallback, set];
}

/** Removes every setting this browser remembers, of every user. */
export function clearBrowserPrefs(): void {
  const s = storage();
  if (!s) return;
  try {
    const keys = Array.from({ length: s.length }, (_, i) => s.key(i)).filter(
      (k): k is string => k !== null && k.startsWith(PREFIX),
    );
    for (const k of keys) s.removeItem(k);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
