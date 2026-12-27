import { fireEvent, screen } from "@testing-library/react";
import { renderWithConfig } from "../../../../tests/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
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

const toString = vi.hoisted(() => vi.fn());
vi.mock("qrcode", () => ({ default: { toString } }));

import { TwoFactorSetup } from "./two-factor-setup";

async function toVerifyStep() {
  enable.mockResolvedValue({
    data: {
      method: "totp",
      totpURI: "otpauth://totp/x?secret=ABC123",
      backupCodes: ["code-1", "code-2"],
    },
  });
  renderWithConfig(<TwoFactorSetup />);
  fireEvent.change(screen.getByLabelText("Passwort"), {
    target: { value: "geheim" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Weiter" }));
  await screen.findByLabelText("Code aus der App");
}

describe("TwoFactorSetup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toString.mockResolvedValue("<svg></svg>");
  });

  it("asks for the password in the Sie form", () => {
    renderWithConfig(<TwoFactorSetup />);

    expect(
      screen.getByText(
        "Für Administrator-Konten ist ein zweiter Faktor erforderlich. Bestätigen Sie zunächst Ihr Passwort.",
      ),
    ).toBeInTheDocument();
  });

  it("offers a Passwort vergessen link on the password step, and only there", async () => {
    renderWithConfig(<TwoFactorSetup />);

    expect(
      screen.getByRole("link", { name: "Passwort vergessen?" }),
    ).toHaveAttribute("href", "/forgot-password");

    enable.mockResolvedValue({
      data: {
        method: "totp",
        totpURI: "otpauth://totp/x?secret=ABC123",
        backupCodes: ["code-1"],
      },
    });
    fireEvent.change(screen.getByLabelText("Passwort"), {
      target: { value: "geheim" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Weiter" }));
    await screen.findByLabelText("Code aus der App");
    expect(
      screen.queryByRole("link", { name: "Passwort vergessen?" }),
    ).not.toBeInTheDocument();
  });

  it("explains the QR code in the Sie form", async () => {
    await toVerifyStep();

    expect(
      screen.getByText(
        "Scannen Sie den QR-Code mit einer Authenticator-App (z. B. Google Authenticator, Aegis) und geben Sie den angezeigten Code ein.",
      ),
    ).toBeInTheDocument();
  });

  it("points to the key when the QR code cannot be made", async () => {
    toString.mockRejectedValue(new Error("no qr"));
    await toVerifyStep();

    expect(
      screen.getByText(
        "QR-Code konnte nicht erzeugt werden – nutzen Sie den Schlüssel unten.",
      ),
    ).toBeInTheDocument();
  });

  it("asks to check the device clock after a wrong code", async () => {
    await toVerifyStep();
    verifyTotp.mockResolvedValue({ error: { message: "x" } });
    fireEvent.change(screen.getByLabelText("Code aus der App"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aktivieren" }));

    expect(
      await screen.findByText(
        "Der Code ist ungültig. Prüfen Sie die Uhrzeit Ihres Geräts und versuchen Sie es erneut.",
      ),
    ).toBeInTheDocument();
  });

  it("asks to keep the recovery codes in the Sie form", async () => {
    await toVerifyStep();
    verifyTotp.mockResolvedValue({ error: null });
    fireEvent.change(screen.getByLabelText("Code aus der App"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aktivieren" }));

    expect(
      await screen.findByText(
        "Bewahren Sie diese Wiederherstellungscodes sicher auf. Jeder Code funktioniert genau einmal.",
      ),
    ).toBeInTheDocument();
  });
});
