import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIsMobile } from "./use-mobile";

// Whether the window is narrower than the md breakpoint (768 px): the sidebar
// and the period picker switch to their phone layout below it.

function Layout() {
  return <p data-testid="layout">{useIsMobile() ? "phone" : "desktop"}</p>;
}

const shown = () => screen.getByTestId("layout");

/**
 * The media query lists the hook asks for. jsdom's own never fires "change",
 * so the test sends it, as a browser does when the width crosses 768 px.
 */
function fakeMediaQueries() {
  const listeners = new Set<() => void>();
  const queries: string[] = [];
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    queries.push(query);
    return {
      matches: false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        listeners.delete(listener),
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
  });
  return {
    queries,
    listeners,
    /** The window gets `width` wide, and the query reports the change. */
    resize(width: number) {
      window.innerWidth = width;
      for (const listener of listeners) listener();
    },
  };
}

describe("useIsMobile", () => {
  let width: number;
  beforeEach(() => {
    width = window.innerWidth;
  });
  afterEach(() => {
    window.innerWidth = width;
    vi.restoreAllMocks();
  });

  it("is the phone layout in a window narrower than 768 px", () => {
    window.innerWidth = 767;
    render(<Layout />);

    expect(shown()).toHaveTextContent("phone");
  });

  it("is the desktop layout from 768 px on", () => {
    window.innerWidth = 768;
    render(<Layout />);

    expect(shown()).toHaveTextContent("desktop");
  });

  it("switches when the window gets narrower or wider than 768 px", () => {
    const media = fakeMediaQueries();
    window.innerWidth = 1024;
    render(<Layout />);
    expect(media.queries).toContain("(max-width: 767px)");

    act(() => media.resize(390));
    expect(shown()).toHaveTextContent("phone");

    act(() => media.resize(1024));
    expect(shown()).toHaveTextContent("desktop");
  });

  it("stops listening when the component goes", () => {
    const media = fakeMediaQueries();
    const { unmount } = render(<Layout />);
    expect(media.listeners.size).toBe(1);

    unmount();

    expect(media.listeners.size).toBe(0);
  });

  // The server has no window. The browser renders the same while it hydrates,
  // so the page matches the HTML, and then the window's layout.
  it("is the desktop layout on the server, also for a phone", () => {
    window.innerWidth = 390;

    expect(renderToString(<Layout />)).toContain("desktop");
  });
});
