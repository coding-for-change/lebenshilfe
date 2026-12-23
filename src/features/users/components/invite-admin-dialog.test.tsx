import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import type { InviteAdminUserInput } from "../schemas";

// The role choice in "Neuen Admin einladen". The main admin role is OWNER in
// the code; users read "Hauptadmin" everywhere.

const invite = vi.hoisted(() =>
  vi.fn<
    (input: InviteAdminUserInput) => Promise<ActionResult<{ success: true }>>
  >(),
);
vi.mock("../actions", () => ({ inviteAdminUserAction: invite }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { InviteAdminDialog } from "./invite-admin-dialog";

function renderDialog(currentUserRole: Role) {
  const user = userEvent.setup();
  render(
    <InviteAdminDialog
      open
      onOpenChange={() => {}}
      currentUserRole={currentUserRole}
    />,
  );
  return { user, role: screen.getByRole("combobox", { name: "Rolle" }) };
}

describe("InviteAdminDialog: the role choice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invite.mockResolvedValue({ ok: true, data: { success: true } });
  });

  it("lets a Hauptadmin invite a Hauptadmin, named as such", async () => {
    const { user, role } = renderDialog(Role.OWNER);
    expect(role).toHaveTextContent("Admin");
    expect(
      screen.getByText(
        "Admins verwalten den Bereich, können aber keine Hauptadmins ernennen.",
      ),
    ).toBeVisible();

    await user.click(role);
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Admin", "Hauptadmin"]);
    await user.click(screen.getByRole("option", { name: "Hauptadmin" }));

    expect(role).toHaveTextContent("Hauptadmin");
    expect(
      screen.getByText(
        "Hauptadmins können andere Hauptadmins ernennen oder entfernen.",
      ),
    ).toBeVisible();

    await user.type(screen.getByLabelText("Name"), "Kim Beispiel");
    await user.type(screen.getByLabelText("E-Mail"), "kim@example.test");
    await user.click(screen.getByRole("button", { name: "Einladung senden" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Einladung an kim@example.test gesendet.",
      ),
    );
    expect(invite).toHaveBeenCalledWith({
      name: "Kim Beispiel",
      email: "kim@example.test",
      role: Role.OWNER,
    });
  });

  it("offers an admin only the Admin role", async () => {
    const { user, role } = renderDialog(Role.ADMIN);

    await user.click(role);

    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Admin"]);
  });
});
