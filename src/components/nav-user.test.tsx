import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SidebarProvider } from "@/components/ui/sidebar";
import { signOutOfApp } from "@/lib/sign-out";
import { NavUser } from "./nav-user";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/sign-out", () => ({ signOutOfApp: vi.fn() }));

beforeAll(() => {
  // jsdom has neither: the sidebar asks for the viewport width, and Radix
  // measures the menu.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

describe("NavUser", () => {
  it("signs out through signOutOfApp, which also forgets this browser's settings", async () => {
    const user = userEvent.setup();
    render(
      <SidebarProvider>
        <NavUser
          user={{ name: "Erika Beispiel", email: "erika@example.org" }}
        />
      </SidebarProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Erika Beispiel/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Abmelden" }));

    expect(signOutOfApp).toHaveBeenCalledWith(router);
  });
});
