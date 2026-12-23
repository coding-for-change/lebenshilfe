import { beforeEach, describe, expect, it, vi } from "vitest";

// Inviting an Admin or Hauptadmin: the name the admin entered goes with the
// invitation, because sign-up takes it from there (decision A2). Before, the
// use case passed only the email and the role, and the name was lost. Only
// the edges are mocked: the session, the facades and the logger.
vi.mock("@/lib/auth-guards", () => ({
  requireAdmin: vi.fn(async () => ({ id: "owner-1", role: "OWNER" })),
  requireOwner: vi.fn(async () => ({ id: "owner-1", role: "OWNER" })),
}));
vi.mock("@/lib/logger", () => ({ logBusinessEvent: vi.fn() }));
vi.mock("@/features/invitations/facade", () => ({
  InvitationFacade: { generateAndSendInvite: vi.fn() },
}));
vi.mock("@/features/users/facade", () => ({
  UserFacade: { getByEmail: vi.fn() },
}));
vi.mock("@/features/school-assistants/facade", () => ({
  SchoolAssistantsFacade: { getByEmail: vi.fn() },
}));

import { Role } from "@/generated/prisma";
import { InvitationFacade } from "@/features/invitations/facade";
import { UserFacade } from "@/features/users/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import type { InviteAdminUserInput } from "@/features/users/schemas";
import { inviteAdminUserUseCase } from "./invite-admin-user";

describe("inviteAdminUserUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(UserFacade.getByEmail).mockResolvedValue(null);
    vi.mocked(SchoolAssistantsFacade.getByEmail).mockResolvedValue(null);
    vi.mocked(InvitationFacade.generateAndSendInvite).mockResolvedValue({
      id: "invitation-1",
    } as Awaited<ReturnType<typeof InvitationFacade.generateAndSendInvite>>);
  });

  it.each([Role.ADMIN, Role.OWNER])(
    "sends the %s invitation with the name the admin entered, trimmed",
    async (role) => {
      await inviteAdminUserUseCase({
        name: "  Alex Admin  ",
        email: " Alex@Example.TEST ",
        role,
      });

      expect(InvitationFacade.generateAndSendInvite).toHaveBeenCalledTimes(1);
      expect(InvitationFacade.generateAndSendInvite).toHaveBeenCalledWith(
        { userId: "owner-1", role: "OWNER" },
        "alex@example.test",
        role,
        "Alex Admin",
      );
    },
  );

  it("sends nothing without a name", async () => {
    await expect(
      inviteAdminUserUseCase({
        name: "   ",
        email: "alex@example.test",
        role: Role.ADMIN,
      }),
    ).rejects.toThrow("Name fehlt.");

    expect(InvitationFacade.generateAndSendInvite).not.toHaveBeenCalled();
  });

  // The dialog offers no other role, but a request can still carry one. The
  // refusal names the roles as the app shows them (OWNER is "Hauptadmin").
  it("refuses any role but Admin and Hauptadmin, and sends nothing", async () => {
    const input = {
      name: "Alex Admin",
      email: "alex@example.test",
      role: Role.SCHOOL_ASSISTANT,
    } as unknown as InviteAdminUserInput;

    await expect(inviteAdminUserUseCase(input)).rejects.toThrow(
      "Rolle muss Admin oder Hauptadmin sein.",
    );

    expect(InvitationFacade.generateAndSendInvite).not.toHaveBeenCalled();
  });
});
