import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const signUp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({
  authClient: { signUp: { email: signUp } },
}));

import { OnboardForm } from "./onboard-form";

describe("OnboardForm", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signUp.mockResolvedValue({ error: null });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks to complete the registration in the Sie form", () => {
    render(
      <OnboardForm
        token="t"
        email="sb@example.test"
        name={null}
      />,
    );

    expect(
      screen.getByText("Schließen Sie Ihre Registrierung ab."),
    ).toBeInTheDocument();
  });

  it("says in the Sie form that the person is being forwarded", async () => {
    render(
      <OnboardForm
        token="t"
        email="sb@example.test"
        name="Anna"
      />,
    );
    fireEvent.change(screen.getByLabelText("Passwort"), {
      target: { value: "ein-langes-passwort" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Profil|Konto|Registr/ }),
    );

    expect(
      await screen.findByText("Sie werden ins Dashboard weitergeleitet…"),
    ).toBeInTheDocument();
  });
});
