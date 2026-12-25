import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { signOutOfApp } from "@/lib/sign-out";
import { SettingsDialog } from "./settings-dialog";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/sign-out", () => ({ signOutOfApp: vi.fn() }));

describe("SettingsDialog", () => {
  it("signs out through signOutOfApp, which also forgets this browser's settings", async () => {
    const user = userEvent.setup();
    render(
      <SettingsDialog
        open
        onOpenChange={() => {}}
        name="Erika Beispiel"
        email="erika@example.org"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Konto" }));

    await user.click(screen.getByRole("button", { name: "Abmelden" }));
    expect(signOutOfApp).toHaveBeenCalledWith(router);
  });
});
