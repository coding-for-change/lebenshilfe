import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { getOnboardingStateUseCase } from "@/use-cases/get-onboarding-state";
import { InvitationFacade } from "@/features/invitations/facade";
import {
  createInvitation,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// What the onboarding page (/onboard?token=…) says about an invitation link.
// It is public: the token is the only authorization, so these answers are all
// that a link holder learns.

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

async function profileFor(email: string, name = "Sam Beispiel") {
  return prisma.schoolAssistantProfile.create({ data: { email, name } });
}

describeDb("onboarding state of an invitation link", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("tells a valid admin link by its email and role, without a name", async () => {
    const invite = await createInvitation({
      email: "neu.admin@example.test",
      role: Role.ADMIN,
    });
    expect(await getOnboardingStateUseCase(invite.token)).toEqual({
      valid: true,
      email: "neu.admin@example.test",
      role: Role.ADMIN,
      name: null,
    });
    expect(await InvitationFacade.getTokenState(invite.token)).toMatchObject({
      state: "valid",
      invite: { id: invite.id },
    });
  });

  it("names a Schulbegleiter as in the profile the admin created", async () => {
    const invite = await createInvitation({ email: "sam@example.test" });
    await profileFor("sam@example.test", "Sam Beispiel");
    expect(await getOnboardingStateUseCase(invite.token)).toEqual({
      valid: true,
      email: "sam@example.test",
      role: Role.SCHOOL_ASSISTANT,
      name: "Sam Beispiel",
    });
  });

  it.each<[string, () => Promise<string>, string]>([
    ["an unknown token", async () => "kein-solcher-token", "notfound"],
    [
      "a link that was used",
      async () => (await createInvitation({ isUsed: true })).token,
      "used",
    ],
    [
      "a withdrawn link",
      async () => (await createInvitation({ expiresAt: new Date(0) })).token,
      "revoked",
    ],
    [
      "a link whose 7 days ran out",
      async () =>
        (
          await createInvitation({
            createdAt: daysAgo(8),
            expiresAt: daysAgo(1),
          })
        ).token,
      "expired",
    ],
    [
      "a link replaced by a newer one",
      async () => {
        const old = await createInvitation({
          email: "zweimal@example.test",
          expiresAt: new Date(0),
          createdAt: daysAgo(2),
        });
        await createInvitation({ email: "zweimal@example.test" });
        return old.token;
      },
      "replaced",
    ],
    [
      "a link replaced by a newer one that was used",
      async () => {
        const old = await createInvitation({
          email: "zweimal@example.test",
          expiresAt: new Date(0),
          createdAt: daysAgo(2),
        });
        await createInvitation({ email: "zweimal@example.test", isUsed: true });
        return old.token;
      },
      "used",
    ],
    [
      "an open Schulbegleiter link whose profile was deleted",
      async () =>
        (await createInvitation({ role: Role.SCHOOL_ASSISTANT })).token,
      "revoked",
    ],
  ])("answers %s with %s", async (_, link, reason) => {
    const token = await link();
    const invitations = await prisma.invitation.findMany();

    expect(await getOnboardingStateUseCase(token)).toEqual({
      valid: false,
      reason,
    });
    // Looking at a link changes nothing.
    expect(await prisma.invitation.findMany()).toEqual(invitations);
    expect(await prisma.user.count()).toBe(0);
  });

  // Known bug A4: a closed invitation link answers differently depending on whether its email has an account. Remove .fails when fixed.
  it.fails(
    "answers a closed link the same whether or not its email has an account",
    async () => {
      const withAccount = await createInvitation({
        email: "hat.konto@example.test",
        role: Role.ADMIN,
        expiresAt: daysAgo(1),
      });
      await createUser(Role.ADMIN, { email: "hat.konto@example.test" });
      const withoutAccount = await createInvitation({
        email: "kein.konto@example.test",
        role: Role.ADMIN,
        expiresAt: daysAgo(1),
      });

      expect(await getOnboardingStateUseCase(withAccount.token)).toEqual(
        await getOnboardingStateUseCase(withoutAccount.token),
      );
    },
  );
});
