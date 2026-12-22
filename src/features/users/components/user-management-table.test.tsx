import { render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma/browser";

// A device set to New York time. Set before the table loads, as the date
// formatters are created when their module loads.
vi.hoisted(() => {
  vi.stubEnv("TZ", "America/New_York");
});

const { UserManagementTable } = await import("./user-management-table");

// The Server Actions behind the table's buttons; these tests never click.
vi.mock("../actions", () => ({
  inviteAdminUserAction: vi.fn(),
  promoteUserToOwnerAction: vi.fn(),
  removeAdminUserAction: vi.fn(),
  resetUserTwoFactorAction: vi.fn(),
  unlockUserTwoFactorAction: vi.fn(),
  resendAdminInvitationAction: vi.fn(),
  cancelAdminInvitationAction: vi.fn(),
}));

describe("UserManagementTable on a device set to New York time", () => {
  beforeAll(() => {
    // jsdom has neither: the table switches to cards on small screens, and
    // Radix measures some of its elements.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList;
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("shows when a user was added by the Berlin clock", () => {
    // 00:30 on 1 December in Berlin, still 30 November (18:30) in New York.
    render(
      <UserManagementTable
        users={[
          {
            id: "user-1",
            name: "Testperson Eins",
            email: "admin@example.test",
            role: Role.ADMIN,
            createdAt: "2026-11-30T23:30:00.000Z",
            twoFactorEnabled: false,
            hasTwoFactorRow: false,
          },
        ]}
        invitations={[]}
        ownerCount={1}
        currentUser={{ id: "user-2", role: Role.OWNER }}
      />,
    );

    expect(screen.getAllByText(/01\.12\.2026/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/30\.11\.2026/)).not.toBeInTheDocument();
  });

  const self = {
    id: "user-2",
    name: "Testperson Zwei",
    email: "owner@example.test",
    role: Role.OWNER,
    createdAt: "2026-11-30T23:30:00.000Z",
    twoFactorEnabled: false,
    hasTwoFactorRow: false,
  };
  const renderSelf = () =>
    render(
      <UserManagementTable
        users={[self]}
        invitations={[]}
        ownerCount={1}
        currentUser={{ id: self.id, role: Role.OWNER }}
      />,
    );

  it("marks the signed-in user with (Sie), in the table and in the cards", () => {
    // Both layouts are in the page; CSS shows one of them.
    renderSelf();

    expect(screen.getAllByText("Testperson Zwei (Sie)")).toHaveLength(2);
  });

  // The invited person signs up with the name on the invitation and cannot
  // change it (decision A2), so the admin must be able to check it before.
  it("shows an open invitation by the name it was sent with, in the table and in the cards", () => {
    render(
      <UserManagementTable
        users={[self]}
        invitations={[
          {
            id: "invitation-1",
            email: "alex@example.test",
            name: "Alex Admin",
            role: Role.ADMIN,
            createdAt: "2026-12-01T09:00:00.000Z",
          },
          // Sent before the name was stored.
          {
            id: "invitation-2",
            email: "alt@example.test",
            name: null,
            role: Role.ADMIN,
            createdAt: "2026-12-01T09:00:00.000Z",
          },
        ]}
        ownerCount={1}
        currentUser={{ id: self.id, role: Role.OWNER }}
      />,
    );

    expect(screen.getAllByText("Alex Admin")).toHaveLength(2);
    expect(screen.getAllByText("Ausstehende Einladung")).toHaveLength(2);
  });
});
