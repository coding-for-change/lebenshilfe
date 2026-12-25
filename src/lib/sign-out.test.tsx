import { afterEach, describe, expect, it, vi } from "vitest";
import { authClient } from "@/lib/auth-client";
import { signOutOfApp } from "./sign-out";

// A .tsx test so it runs in the DOM project: it needs localStorage.
vi.mock("@/lib/auth-client", () => ({
  authClient: { signOut: vi.fn() },
}));

afterEach(() => localStorage.clear());

describe("signOutOfApp", () => {
  it("forgets this browser's settings, ends the session and goes to the login", async () => {
    localStorage.setItem("lebenshilfe:u-1:calendar-hours", '{"later":true}');
    const order: string[] = [];
    vi.mocked(authClient.signOut).mockImplementation(async () => {
      order.push(
        `signOut, settings ${localStorage.length === 0 ? "gone" : "kept"}`,
      );
      return { data: { success: true }, error: null };
    });
    const router = {
      push: vi.fn((href: string) => order.push(`push ${href}`)),
      refresh: vi.fn(() => order.push("refresh")),
    };

    await signOutOfApp(router);

    expect(order).toEqual(["signOut, settings gone", "push /login", "refresh"]);
  });
});
