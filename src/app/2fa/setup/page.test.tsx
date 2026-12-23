import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, type TestUser } from "../../../../tests/session";

// The page that sets up two-factor authentication, as the server renders it
// for the signed-in user. The page loads its data again while it is open
// (AutoRefresh: every 60 s, and when the admin comes back to it, for example
// from the password manager where they saved the backup codes). Once the
// code is verified, the account counts as set up, and the page loaded again
// must not take the codes away before "Fertig" (DECISIONS.md, "A refresh
// never costs typed input"). An account already set up still goes on to
// the start page.

const navigation = vi.hoisted(() => {
  // redirect() never returns: Next.js throws to end the render.
  class Redirect extends Error {
    constructor(readonly url: string) {
      super(`redirect to ${url}`);
    }
  }
  return {
    Redirect,
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  };
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new navigation.Redirect(url);
  },
  useRouter: () => ({
    push: navigation.push,
    refresh: navigation.refresh,
    replace: navigation.replace,
  }),
}));

const enable = vi.hoisted(() => vi.fn());
const verifyTotp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({
  authClient: { twoFactor: { enable, verifyTotp } },
}));
vi.mock("./actions", () => ({
  prepareTwoFactorSetupAction: vi.fn(async () => ({
    ok: true,
    data: { success: true },
  })),
}));
vi.mock("qrcode", () => ({
  default: { toString: vi.fn(async () => "<svg></svg>") },
}));

import TwoFactorSetupPage from "./page";

const ADMIN: TestUser = {
  id: "admin-1",
  name: "Erika Beispiel",
  email: "erika@example.test",
  role: "ADMIN",
  twoFactorEnabled: false,
};

/**
 * The page as the server renders it for the admin, or the URL it sends
 * them to instead.
 */
async function serverPage(twoFactorEnabled: boolean) {
  actAs({ ...ADMIN, twoFactorEnabled });
  try {
    return { page: await TwoFactorSetupPage() };
  } catch (error) {
    if (error instanceof navigation.Redirect) return { redirectTo: error.url };
    throw error;
  }
}

/** Sets 2FA up through the password and the code, up to the backup codes. */
async function toBackupCodes() {
  enable.mockResolvedValue({
    data: {
      method: "totp",
      totpURI: "otpauth://totp/x?secret=ABC123",
      backupCodes: ["code-1", "code-2"],
    },
  });
  verifyTotp.mockResolvedValue({ error: null });
  const { page } = await serverPage(false);
  const view = render(page!);
  fireEvent.change(screen.getByLabelText("Passwort"), {
    target: { value: "geheim" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Weiter" }));
  fireEvent.change(await screen.findByLabelText("Code aus der App"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Aktivieren" }));
  expect(await screen.findByText("code-1")).toBeInTheDocument();
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the 2FA setup page", () => {
  it("keeps the backup codes when the page loads its data again after the code was verified", async () => {
    const view = await toBackupCodes();

    // The page loaded again: the account now has 2FA set up.
    const reloaded = await serverPage(true);
    expect(reloaded.redirectTo).toBeUndefined();
    view.rerender(reloaded.page!);

    expect(screen.getByText("code-1")).toBeInTheDocument();
    expect(screen.getByText("code-2")).toBeInTheDocument();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("goes on to the start page with Fertig once the codes are saved, after a reload too", async () => {
    const view = await toBackupCodes();
    view.rerender((await serverPage(true)).page!);

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Ich habe die Wiederherstellungscodes an einem sicheren Ort gespeichert.",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Fertig" }));

    expect(navigation.push).toHaveBeenCalledWith("/");
  });

  it("sends an account that has 2FA set up on to the start page, without a form", async () => {
    const { page, redirectTo } = await serverPage(true);
    if (page) render(page);

    expect(redirectTo ?? navigation.replace.mock.calls[0]?.[0]).toBe("/");
    expect(screen.queryByLabelText("Passwort")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Weiter" }),
    ).not.toBeInTheDocument();
  });

  it("asks for the password of an account without 2FA", async () => {
    const { page, redirectTo } = await serverPage(false);
    render(page!);

    expect(redirectTo).toBeUndefined();
    expect(screen.getByLabelText("Passwort")).toBeInTheDocument();
    expect(navigation.replace).not.toHaveBeenCalled();
  });
});
