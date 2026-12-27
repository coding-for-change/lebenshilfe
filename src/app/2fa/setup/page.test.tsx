import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithConfig } from "../../../../tests/config";
import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logger";
import { actAs, type TestUser } from "../../../../tests/session";

// The page that sets up two-factor authentication, as the server renders it
// for the signed-in user. The set-up is finished only once the user confirms
// that they saved the backup codes, and the server stores that (decided
// 2026-12-23). Until then the page shows the same codes again whenever it
// loads: a reload, a new sign-in, or AutoRefresh while it is open (every
// 60 s, and when the admin comes back from the password manager where they
// saved the codes). Once confirmed, the page sends the user on.

const navigation = vi.hoisted(() => {
  // redirect() never returns: Next.js throws to end the render.
  class Redirect extends Error {
    constructor(readonly url: string) {
      super(`redirect to ${url}`);
    }
  }
  return { Redirect };
});
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new navigation.Redirect(url);
  },
}));

const enable = vi.hoisted(() => vi.fn());
const verifyTotp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({
  authClient: { twoFactor: { enable, verifyTotp } },
}));
// The codes as Better Auth stores them for the account, decrypted.
const viewBackupCodes = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth: { api: { viewBackupCodes } } }));
const confirmCodes = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({
  prepareTwoFactorSetupAction: vi.fn(async () => ({
    ok: true,
    data: { success: true },
  })),
  confirmTwoFactorBackupCodesAction: confirmCodes,
}));
vi.mock("qrcode", () => ({
  default: { toString: vi.fn(async () => "<svg></svg>") },
}));

import TwoFactorSetupPage from "./page";

const CODES = ["abcde-12345", "fghij-67890"];
const SAVED =
  "Ich habe die Wiederherstellungscodes an einem sicheren Ort gespeichert.";

const ADMIN: TestUser = {
  id: "admin-1",
  name: "Erika Beispiel",
  email: "erika@example.test",
  role: "ADMIN",
  twoFactorEnabled: false,
};
const SET_UP_UNCONFIRMED = { twoFactorEnabled: true };
const SET_UP_CONFIRMED = {
  twoFactorEnabled: true,
  twoFactorBackupCodesConfirmedAt: new Date("2026-12-23T10:00:00.000Z"),
};

/**
 * The page as the server renders it for the admin, or the URL it sends
 * them to instead.
 */
async function serverPage(account: Partial<TestUser> = {}) {
  actAs({ ...ADMIN, ...account });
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
      backupCodes: CODES,
    },
  });
  verifyTotp.mockResolvedValue({ error: null });
  const { page } = await serverPage();
  const view = renderWithConfig(page!);
  fireEvent.change(screen.getByLabelText("Passwort"), {
    target: { value: "geheim" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Weiter" }));
  fireEvent.change(await screen.findByLabelText("Code aus der App"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Aktivieren" }));
  expect(await screen.findByText(CODES[0])).toBeInTheDocument();
  return view;
}

function expectTheCodes() {
  for (const code of CODES) expect(screen.getByText(code)).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: SAVED })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Fertig" })).toBeDisabled();
  expect(screen.queryByLabelText("Passwort")).not.toBeInTheDocument();
}

beforeEach(() => {
  vi.clearAllMocks();
  viewBackupCodes.mockResolvedValue({ status: true, backupCodes: CODES });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the 2FA setup page", () => {
  it("asks for the password of an account without 2FA, and reads no codes", async () => {
    const { page, redirectTo } = await serverPage();
    renderWithConfig(page!);

    expect(redirectTo).toBeUndefined();
    expect(screen.getByLabelText("Passwort")).toBeInTheDocument();
    expect(viewBackupCodes).not.toHaveBeenCalled();
  });

  it("shows the codes of a set-up not confirmed yet, read for the signed-in account", async () => {
    const { page, redirectTo } = await serverPage(SET_UP_UNCONFIRMED);
    renderWithConfig(page!);

    expect(redirectTo).toBeUndefined();
    expect(viewBackupCodes).toHaveBeenCalledWith({
      body: { userId: "admin-1" },
    });
    expectTheCodes();
  });

  it("shows the same codes again on every load until they are confirmed", async () => {
    renderWithConfig((await serverPage(SET_UP_UNCONFIRMED)).page!);
    expectTheCodes();

    // A reload: a new page, without what the last one held.
    document.body.innerHTML = "";
    renderWithConfig((await serverPage(SET_UP_UNCONFIRMED)).page!);

    expectTheCodes();
  });

  it("keeps the codes it just created when the page loads its data again", async () => {
    const view = await toBackupCodes();

    // AutoRefresh: the account now has 2FA set up, not confirmed yet.
    const reloaded = await serverPage(SET_UP_UNCONFIRMED);
    expect(reloaded.redirectTo).toBeUndefined();
    view.rerender(reloaded.page!);

    expectTheCodes();
  });

  it("confirms the saved codes on the server with Fertig", async () => {
    confirmCodes.mockResolvedValue({ ok: true, data: undefined });
    renderWithConfig((await serverPage(SET_UP_UNCONFIRMED)).page!);

    fireEvent.click(screen.getByRole("checkbox", { name: SAVED }));
    fireEvent.click(screen.getByRole("button", { name: "Fertig" }));

    await waitFor(() => expect(confirmCodes).toHaveBeenCalledTimes(1));
    expect(confirmCodes).toHaveBeenCalledWith();
    expect(screen.getByRole("button", { name: "Fertig" })).toBeDisabled();
  });

  it("keeps the codes and says why when the confirmation is refused", async () => {
    confirmCodes.mockResolvedValue({
      ok: false,
      error:
        "Die Zwei-Faktor-Authentifizierung ist für Ihr Konto noch nicht eingerichtet.",
    });
    renderWithConfig((await serverPage(SET_UP_UNCONFIRMED)).page!);

    fireEvent.click(screen.getByRole("checkbox", { name: SAVED }));
    fireEvent.click(screen.getByRole("button", { name: "Fertig" }));

    expect(
      await screen.findByText(
        "Die Zwei-Faktor-Authentifizierung ist für Ihr Konto noch nicht eingerichtet.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(CODES[0])).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fertig" })).toBeEnabled();
  });

  it("sends an account whose codes are confirmed on to the start page, without the codes", async () => {
    const { page, redirectTo } = await serverPage(SET_UP_CONFIRMED);

    expect(page).toBeUndefined();
    expect(redirectTo).toBe("/");
    expect(viewBackupCodes).not.toHaveBeenCalled();
  });

  // 2FA is on and not confirmed, but the account has no stored set-up, or
  // one whose codes can't be read: Better Auth refuses to read the codes.
  // Before, the page then failed with the generic error page, and the guards
  // kept sending the admin back to it.
  describe("a set-up whose codes can't be read", () => {
    const INCOMPLETE = (resetBy: string) =>
      `Ihre Zwei-Faktor-Einrichtung ist unvollständig. Bitten Sie ${resetBy}, in der Benutzerverwaltung bei Ihrem Konto „2FA zurücksetzen“ zu wählen. Danach laden Sie diese Seite neu und richten die Zwei-Faktor-Authentifizierung neu ein.`;

    it.each([
      ["BACKUP_CODES_NOT_ENABLED", "Backup codes aren't enabled"],
      ["INVALID_BACKUP_CODE", "Invalid backup code"],
    ])(
      "says who resets it when Better Auth answers %s, and offers no set-up",
      async (code, message) => {
        viewBackupCodes.mockRejectedValue(
          new APIError("BAD_REQUEST", { code, message }),
        );
        const logged = vi.spyOn(logger, "error");

        const { page, redirectTo } = await serverPage(SET_UP_UNCONFIRMED);
        renderWithConfig(page!);

        expect(redirectTo).toBeUndefined();
        expect(screen.getByText(INCOMPLETE("einen Admin"))).toBeInTheDocument();
        expect(screen.queryByLabelText("Passwort")).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Fertig" }),
        ).not.toBeInTheDocument();
        // Logged once, without the account.
        expect(logged).toHaveBeenCalledTimes(1);
        const line = JSON.stringify(logged.mock.calls);
        expect(line).toContain("APIError");
        for (const personal of [ADMIN.id, ADMIN.email, ADMIN.name]) {
          expect(line).not.toContain(personal);
        }
      },
    );

    it("asks a Hauptadmin for another Hauptadmin: only one can reset their 2FA", async () => {
      viewBackupCodes.mockRejectedValue(
        new APIError("BAD_REQUEST", { code: "BACKUP_CODES_NOT_ENABLED" }),
      );

      const { page } = await serverPage({
        ...SET_UP_UNCONFIRMED,
        role: "OWNER",
      });
      renderWithConfig(page!);

      expect(
        screen.getByText(INCOMPLETE("einen anderen Hauptadmin")),
      ).toBeInTheDocument();
    });

    it("fails as before on any other error, such as the database not reachable", async () => {
      viewBackupCodes.mockRejectedValue(new Error("database not reachable"));

      await expect(serverPage(SET_UP_UNCONFIRMED)).rejects.toThrow(
        "database not reachable",
      );
    });
  });
});
