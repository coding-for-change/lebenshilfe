import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
}));

const verifyTotp = vi.hoisted(() => vi.fn());
const verifyBackupCode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({
  authClient: { twoFactor: { verifyTotp, verifyBackupCode } },
}));

import { TwoFactorVerify } from "./two-factor-verify";

async function submitWith(error: { code?: string; status?: number }) {
  verifyTotp.mockResolvedValue({ error });
  fireEvent.change(screen.getByLabelText("Code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Bestätigen" }));
}

describe("TwoFactorVerify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks for the code of the authenticator app in the Sie form", () => {
    render(<TwoFactorVerify />);

    expect(
      screen.getByText(
        "Geben Sie den 6-stelligen Code aus Ihrer Authenticator-App ein.",
      ),
    ).toBeInTheDocument();
  });

  it("asks for a recovery code in the Sie form", () => {
    render(<TwoFactorVerify />);
    fireEvent.click(
      screen.getByRole("button", {
        name: /Wiederherstellungscode verwenden/,
      }),
    );

    expect(
      screen.getByText("Geben Sie einen Ihrer Wiederherstellungscodes ein."),
    ).toBeInTheDocument();
  });

  it("tells the person to sign in again when the sign-in has expired", async () => {
    render(<TwoFactorVerify />);
    await submitWith({ code: "INVALID_TWO_FACTOR_COOKIE" });

    expect(
      await screen.findByText(
        "Zu viele Versuche oder die Anmeldung ist abgelaufen. Bitte melden Sie sich erneut mit E-Mail und Passwort an.",
      ),
    ).toBeInTheDocument();
  });

  it("tells the person to wait after too many requests", async () => {
    render(<TwoFactorVerify />);
    await submitWith({ status: 429 });

    expect(
      await screen.findByText(
        "Zu viele Versuche in kurzer Zeit. Bitte warten Sie einen Moment und versuchen Sie es dann erneut.",
      ),
    ).toBeInTheDocument();
  });

  it("asks to try again after a wrong code", async () => {
    render(<TwoFactorVerify />);
    await submitWith({ code: "INVALID_CODE" });

    expect(
      await screen.findByText(
        "Der Code ist ungültig oder abgelaufen. Bitte versuchen Sie es erneut.",
      ),
    ).toBeInTheDocument();
  });

  it("goes home after a right code", async () => {
    verifyTotp.mockResolvedValue({ error: null });
    render(<TwoFactorVerify />);
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Bestätigen" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/"));
  });
});
