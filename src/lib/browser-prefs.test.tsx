import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  BrowserPrefsProvider,
  clearBrowserPrefs,
  useBrowserPref,
} from "./browser-prefs";

// Settings of the screen that this browser remembers for the signed-in user
// (decided by the developer 2026-12-24 for the calendar's hours).

type Pref = { on: boolean };
const OFF: Pref = { on: false };
const parse = (stored: unknown): Pref | null =>
  typeof stored === "object" && stored !== null && "on" in stored
    ? { on: (stored as { on: unknown }).on === true }
    : null;

function asUser(userId: string) {
  return function SignedIn({ children }: { children: ReactNode }) {
    return (
      <BrowserPrefsProvider userId={userId}>{children}</BrowserPrefsProvider>
    );
  };
}

const usePref = () => useBrowserPref("test", OFF, parse);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("useBrowserPref", () => {
  it("keeps a setting only while the screen is open when no one is signed in", () => {
    const { result, unmount } = renderHook(usePref);
    expect(result.current[0]).toEqual(OFF);

    act(() => result.current[1]({ on: true }));
    expect(result.current[0]).toEqual({ on: true });
    expect(localStorage.length).toBe(0);
    unmount();

    expect(renderHook(usePref).result.current[0]).toEqual(OFF);
  });

  it("stores a setting under the signed-in user's id, as JSON, and finds it again", () => {
    const first = renderHook(usePref, { wrapper: asUser("u-1") });
    act(() => first.result.current[1]({ on: true }));
    expect(localStorage.getItem("lebenshilfe:u-1:test")).toBe('{"on":true}');
    first.unmount();

    expect(
      renderHook(usePref, { wrapper: asUser("u-1") }).result.current[0],
    ).toEqual({ on: true });
    // Someone else on the same browser starts from the fallback.
    expect(
      renderHook(usePref, { wrapper: asUser("u-2") }).result.current[0],
    ).toEqual(OFF);
  });

  it("tells every screen of this tab, and follows a change made in another tab", async () => {
    function Shows() {
      const [pref, set] = usePref();
      return (
        <button
          type="button"
          onClick={() => set({ on: !pref.on })}
        >
          {pref.on ? "an" : "aus"}
        </button>
      );
    }
    render(
      <BrowserPrefsProvider userId="u-1">
        <Shows />
        <Shows />
      </BrowserPrefsProvider>,
    );
    const [a, b] = screen.getAllByRole("button");
    await userEvent.click(a);
    expect(b).toHaveTextContent("an");

    // Another tab writes; the browser sends "storage" to this one.
    act(() => {
      localStorage.setItem("lebenshilfe:u-1:test", '{"on":false}');
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(a).toHaveTextContent("aus");
    expect(b).toHaveTextContent("aus");
  });

  it.each([
    ["no JSON", "{"],
    ["a value it doesn't accept", "42"],
  ])("falls back for a stored value that is %s", (_case, raw) => {
    localStorage.setItem("lebenshilfe:u-1:test", raw);
    expect(
      renderHook(usePref, { wrapper: asUser("u-1") }).result.current[0],
    ).toEqual(OFF);
  });

  it("keeps a setting while the screen is open when the browser refuses to store it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const { result } = renderHook(usePref, { wrapper: asUser("u-1") });

    act(() => result.current[1]({ on: true }));
    expect(result.current[0]).toEqual({ on: true });
  });

  it("uses the fallback when the browser allows no storage at all", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const { result } = renderHook(usePref, { wrapper: asUser("u-1") });
    expect(result.current[0]).toEqual(OFF);

    act(() => result.current[1]({ on: true }));
    expect(result.current[0]).toEqual({ on: true });
    expect(() => clearBrowserPrefs()).not.toThrow();
  });

  it("uses the fallback when reading the stored value fails", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(
      renderHook(usePref, { wrapper: asUser("u-1") }).result.current[0],
    ).toEqual(OFF);
  });
});

describe("clearBrowserPrefs", () => {
  it("removes the settings of every user, and nothing else, and the screens show the fallback", () => {
    localStorage.setItem("lebenshilfe:u-1:test", '{"on":true}');
    localStorage.setItem("lebenshilfe:u-2:test", '{"on":true}');
    localStorage.setItem("other-app", "keep");
    const { result } = renderHook(usePref, { wrapper: asUser("u-1") });
    expect(result.current[0]).toEqual({ on: true });

    act(() => clearBrowserPrefs());

    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem("other-app")).toBe("keep");
    expect(result.current[0]).toEqual(OFF);
  });

  it("stops quietly when the browser refuses to remove", () => {
    localStorage.setItem("lebenshilfe:u-1:test", '{"on":true}');
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(() => clearBrowserPrefs()).not.toThrow();
  });
});
