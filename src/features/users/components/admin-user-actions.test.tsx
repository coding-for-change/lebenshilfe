import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";

// The actions menu of an account in the Benutzerverwaltung. The main admin
// role is OWNER in the code; users read "Hauptadmin" everywhere.

const promote = vi.hoisted(() =>
  vi.fn<(id: string) => Promise<ActionResult<{ success: boolean }>>>(),
);
vi.mock("../actions", () => ({
  promoteUserToOwnerAction: promote,
  removeAdminUserAction: vi.fn(),
  resetUserTwoFactorAction: vi.fn(),
  unlockUserTwoFactorAction: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { AdminUserActions } from "./admin-user-actions";

const hauptadmin = { id: "user-haupt", role: Role.OWNER };

function account(role: Role) {
  return {
    id: "user-alex",
    name: "Alex Beispiel",
    email: "alex@example.test",
    role,
    twoFactorEnabled: false,
    hasTwoFactorRow: false,
  };
}

async function openMenu(
  role: Role,
  currentUser: { id: string; role: Role },
  ownerCount = 1,
) {
  const user = userEvent.setup();
  render(
    <AdminUserActions
      user={account(role)}
      currentUser={currentUser}
      ownerCount={ownerCount}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Aktionen" }));
  return user;
}

describe("AdminUserActions: the Hauptadmin role by name", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    promote.mockResolvedValue({ ok: true, data: { success: true } });
  });

  it("lets a Hauptadmin make an admin Hauptadmin, and says so in the question and the message", async () => {
    const user = await openMenu(Role.ADMIN, hauptadmin);

    await user.click(
      screen.getByRole("menuitem", { name: "Zum Hauptadmin befördern" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Zum Hauptadmin befördern?")).toBeVisible();
    expect(dialog).toHaveTextContent(
      "Alex Beispiel erhält volle Hauptadmin-Rechte und kann andere Hauptadmins ernennen oder entfernen.",
    );

    await user.click(within(dialog).getByRole("button", { name: "Befördern" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Alex Beispiel ist jetzt Hauptadmin.",
      ),
    );
    expect(promote).toHaveBeenCalledWith("user-alex");
  });

  it("offers an admin no way to make someone Hauptadmin", async () => {
    await openMenu(Role.ADMIN, { id: "user-admin", role: Role.ADMIN });

    expect(screen.getByRole("menuitem", { name: "Entfernen" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Hauptadmin/ })).toBeNull();
  });

  it("names the last Hauptadmin when it can't be removed", async () => {
    await openMenu(Role.OWNER, hauptadmin, 1);

    expect(
      screen.getByRole("menuitem", { name: "Entfernen (letzter Hauptadmin)" }),
    ).toHaveAttribute("aria-disabled", "true");
  });
});
