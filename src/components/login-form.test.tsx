import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: { signIn: { email: vi.fn() } },
}));

import { LoginForm } from "./login-form";

describe("LoginForm", () => {
  it("asks to sign in in the Sie form", () => {
    render(<LoginForm />);

    expect(
      screen.getByText(
        "Bitte melden Sie sich mit Ihrer E-Mail-Adresse und Ihrem Passwort an.",
      ),
    ).toBeInTheDocument();
  });
});
