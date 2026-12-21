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
    signUp.mockReset();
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

  // The page hands the form the name the admin entered: for a Schulbegleiter
  // from the profile, for an Admin or Hauptadmin from the invitation
  // (decision A2). The person cannot change it.
  it.each([
    ["a Schulbegleiter", "Sam Beispiel"],
    ["an admin", "Alex Admin"],
  ])(
    "shows %s the name the admin entered, locked, and signs up with it",
    async (_, name) => {
      render(
        <OnboardForm
          token="t"
          email="neu@example.test"
          name={name}
        />,
      );
      const field = screen.getByLabelText("Name");
      expect(field).toHaveValue(name);
      expect(field).toBeDisabled();

      fireEvent.change(screen.getByLabelText("Passwort"), {
        target: { value: "ein-langes-passwort" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Profil aktivieren" }),
      );

      await screen.findByText("Sie werden ins Dashboard weitergeleitet…");
      expect(signUp).toHaveBeenCalledWith(
        expect.objectContaining({ email: "neu@example.test", name }),
      );
    },
  );

  // An admin invitation sent before the name was stored has none: the person
  // types it, so nobody gets stuck.
  it("lets the person type their name when no name is known", async () => {
    render(
      <OnboardForm
        token="t"
        email="neu@example.test"
        name={null}
      />,
    );
    const field = screen.getByLabelText("Name");
    expect(field).toHaveValue("");
    expect(field).toBeEnabled();

    fireEvent.change(field, { target: { value: "  Neue Person  " } });
    fireEvent.change(screen.getByLabelText("Passwort"), {
      target: { value: "ein-langes-passwort" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Profil aktivieren" }));

    await screen.findByText("Sie werden ins Dashboard weitergeleitet…");
    expect(signUp).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Neue Person" }),
    );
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
