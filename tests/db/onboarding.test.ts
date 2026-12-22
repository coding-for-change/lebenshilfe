import { isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import { LOGIN_NOTICE } from "@/lib/login-notices";
import { getOnboardingStateUseCase } from "@/use-cases/get-onboarding-state";
import { InvitationFacade } from "@/features/invitations/facade";
import { InvalidInvitationCard } from "@/features/invitations/components/invalid-invitation-card";
import { OnboardForm } from "@/features/invitations/components/onboard-form";
import OnboardPage from "@/app/onboard/page";
import { actAs } from "../session";
import {
  createInvitation,
  createInvitedSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// redirect() never returns: Next.js throws to end the render.
vi.mock("next/navigation", () => ({
  redirect: (url: string): never => {
    throw new Error(`redirect to ${url}`);
  },
}));

// What the onboarding page (/onboard?token=…) says about an invitation link.
// It is public: the token is the only authorization, so these answers are all
// that a link holder learns.

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

describeDb("onboarding state of an invitation link", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("names an admin as the admin entered on the invitation", async () => {
    const invite = await createInvitation({
      email: "neu.admin@example.test",
      role: Role.ADMIN,
      name: "Alex Admin",
    });
    expect(await getOnboardingStateUseCase(invite.token)).toEqual({
      valid: true,
      email: "neu.admin@example.test",
      role: Role.ADMIN,
      name: "Alex Admin",
    });
  });

  // An admin invitation sent before the name was stored: the person types it.
  it("tells a valid admin link without a stored name by its email and role, without a name", async () => {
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
    const { invitation: invite } = await createInvitedSchoolAssistant({
      email: "sam@example.test",
      name: "Sam Beispiel",
    });
    expect(await getOnboardingStateUseCase(invite.token)).toEqual({
      valid: true,
      email: "sam@example.test",
      role: Role.SCHOOL_ASSISTANT,
      name: "Sam Beispiel",
    });
  });

  it.each<[string, string, () => Promise<string>]>([
    ["an unknown token", "notfound", async () => "kein-solcher-token"],
    [
      "a link that was used",
      "used",
      async () =>
        (await createInvitation({ role: Role.SCHOOL_ASSISTANT, isUsed: true }))
          .token,
    ],
    [
      "a withdrawn link",
      "revoked",
      async () =>
        (
          await createInvitation({
            role: Role.SCHOOL_ASSISTANT,
            expiresAt: new Date(0),
          })
        ).token,
    ],
    [
      "a link whose 7 days ran out",
      "expired",
      async () =>
        (
          await createInvitation({
            role: Role.SCHOOL_ASSISTANT,
            createdAt: daysAgo(8),
            expiresAt: daysAgo(1),
          })
        ).token,
    ],
    [
      "a link replaced by a newer one",
      "replaced",
      async () => {
        const old = await createInvitation({
          email: "zweimal@example.test",
          role: Role.SCHOOL_ASSISTANT,
          expiresAt: new Date(0),
          createdAt: daysAgo(2),
        });
        await createInvitation({
          email: "zweimal@example.test",
          role: Role.SCHOOL_ASSISTANT,
        });
        return old.token;
      },
    ],
    [
      "a link replaced by a newer one that was used",
      "used",
      async () => {
        const old = await createInvitation({
          email: "zweimal@example.test",
          role: Role.SCHOOL_ASSISTANT,
          expiresAt: new Date(0),
          createdAt: daysAgo(2),
        });
        await createInvitation({
          email: "zweimal@example.test",
          role: Role.SCHOOL_ASSISTANT,
          isUsed: true,
        });
        return old.token;
      },
    ],
    [
      "an open Schulbegleiter link whose profile was deleted",
      "revoked",
      async () =>
        (await createInvitation({ role: Role.SCHOOL_ASSISTANT })).token,
    ],
  ])("answers %s with %s", async (_, reason, link) => {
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

  // Intended (see get-onboarding-state.ts): people reopen their old
  // invitation link to get back in, so a closed link whose email already has
  // an account answers "used", and the page sends them to the login. If this
  // is ever changed, change this test.
  it.each<[string, () => Promise<string>]>([
    [
      "a withdrawn link",
      async () =>
        (
          await createInvitation({
            email: "hat.konto@example.test",
            role: Role.ADMIN,
            expiresAt: new Date(0),
          })
        ).token,
    ],
    [
      "a link whose 7 days ran out",
      async () =>
        (
          await createInvitation({
            email: "hat.konto@example.test",
            role: Role.ADMIN,
            createdAt: daysAgo(8),
            expiresAt: daysAgo(1),
          })
        ).token,
    ],
    [
      "a link replaced by a newer one",
      async () => {
        const old = await createInvitation({
          email: "hat.konto@example.test",
          role: Role.ADMIN,
          expiresAt: new Date(0),
          createdAt: daysAgo(2),
        });
        await createInvitation({
          email: "hat.konto@example.test",
          role: Role.ADMIN,
        });
        return old.token;
      },
    ],
  ])(
    "answers %s with used when its email already has an account",
    async (_, link) => {
      const token = await link();
      await createUser(Role.ADMIN, { email: "hat.konto@example.test" });

      expect(await getOnboardingStateUseCase(token)).toEqual({
        valid: false,
        reason: "used",
      });
    },
  );
});

describeDb("the onboarding page", () => {
  beforeEach(async () => {
    await resetDatabase();
    actAs(null);
  });

  function open(token?: string) {
    return OnboardPage({ searchParams: Promise.resolve({ token }) });
  }

  /** The props of every element of this component in a rendered tree. */
  function propsOf(component: unknown, node: ReactNode): unknown[] {
    if (Array.isArray(node)) return node.flatMap((n) => propsOf(component, n));
    if (!isValidElement<{ children?: ReactNode }>(node)) return [];
    return node.type === component
      ? [node.props]
      : propsOf(component, node.props.children);
  }

  /** The props of every InvalidInvitationCard in a rendered element tree. */
  function invalidCards(node: ReactNode): unknown[] {
    return propsOf(InvalidInvitationCard, node);
  }

  // The form locks the name field whenever it gets a name (decision A2), so
  // the page must hand it the name the admin entered, for both roles.
  it.each<[string, () => Promise<string>, string | null]>([
    [
      "an Admin, from the invitation",
      async () =>
        (
          await createInvitation({
            email: "neu@example.test",
            role: Role.ADMIN,
            name: "Alex Admin",
          })
        ).token,
      "Alex Admin",
    ],
    [
      "a Hauptadmin, from the invitation",
      async () =>
        (
          await createInvitation({
            email: "neu@example.test",
            role: Role.OWNER,
            name: "Olga Owner",
          })
        ).token,
      "Olga Owner",
    ],
    [
      "a Schulbegleiter, from the profile",
      async () =>
        (
          await createInvitedSchoolAssistant({
            email: "neu@example.test",
            name: "Sam Beispiel",
          })
        ).invitation.token,
      "Sam Beispiel",
    ],
    [
      "nobody, for an admin invitation sent before the name was stored",
      async () =>
        (
          await createInvitation({
            email: "neu@example.test",
            role: Role.ADMIN,
          })
        ).token,
      null,
    ],
  ])("hands the form the name of %s", async (_, setup, name) => {
    const token = await setup();

    expect(propsOf(OnboardForm, await open(token))).toEqual([
      { token, email: "neu@example.test", name },
    ]);
  });

  // Intended: people reopen their old invitation link to get back in, and
  // were confused by an error page.
  it.each<[string, Partial<{ isUsed: boolean; expiresAt: Date }>]>([
    ["an accepted link", { isUsed: true }],
    ["a withdrawn link", { expiresAt: new Date(0) }],
  ])(
    "sends a visitor whose email has an account from %s to the login",
    async (_, closed) => {
      const invite = await createInvitation({
        email: "hat.konto@example.test",
        role: Role.ADMIN,
        ...closed,
      });
      await createUser(Role.ADMIN, { email: "hat.konto@example.test" });

      await expect(open(invite.token)).rejects.toThrow(
        new Error(
          `redirect to /login?notice=${LOGIN_NOTICE.INVITATION_ACCEPTED}`,
        ),
      );
    },
  );

  it("shows a withdrawn link without an account as withdrawn, and stays on the page", async () => {
    const invite = await createInvitation({
      role: Role.ADMIN,
      expiresAt: new Date(0),
    });

    expect(invalidCards(await open(invite.token))).toEqual([
      { reason: "revoked" },
    ]);
  });

  it("sends a signed-in person home", async () => {
    const invite = await createInvitation({ role: Role.ADMIN });
    actAs(await createUser(Role.ADMIN));

    await expect(open(invite.token)).rejects.toThrow(
      new Error("redirect to /"),
    );
    expect(
      await prisma.invitation.findUniqueOrThrow({ where: { id: invite.id } }),
    ).toMatchObject({ isUsed: false });
  });
});
