import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { signOutOfApp } from "@/lib/sign-out";
import { LogoutButton } from "./logout-button";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/sign-out", () => ({ signOutOfApp: vi.fn() }));

describe("LogoutButton", () => {
  it("signs out through signOutOfApp, which also forgets this browser's settings", async () => {
    render(<LogoutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Abmelden" }));
    expect(signOutOfApp).toHaveBeenCalledWith(router);
  });
});
