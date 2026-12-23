import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/mail";
import { Role } from "@/generated/prisma";
import {
  cancelAdminInvitationAction,
  inviteAdminUserAction,
  resendAdminInvitationAction,
} from "@/features/users/actions";
import { resendSchoolAssistantInvitationAction } from "@/features/school-assistants/actions";
import { actAs, type TestUser } from "../session";
import {
  asText,
  auditRecords,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Resending and withdrawing invitations, with their audit records (issue
// #81). The record names the invitation by id and its role; the email stays
// in the invitation row and out of the log.

const NOW = new Date("2026-12-01T09:00:00.000Z");
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

async function openInvitation(
  email: string,
  role: Role,
  name: string | null = null,
) {
  return prisma.invitation.create({
    data: {
      email,
      role,
      name,
      token: `token-${email}-${role}`,
      expiresAt: new Date(NOW.getTime() + 3 * 24 * 60 * 60 * 1000),
    },
  });
}

describeDb("invitations", () => {
  let owner: TestUser;
  let admin: TestUser;
  let sb: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // Only Date: the database driver keeps its real timers.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    owner = await createUser(Role.OWNER);
    admin = await createUser(Role.ADMIN);
    sb = (await createSchoolAssistant()).user;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("resending an admin invitation", () => {
    it("closes the old link, sends a new one with the same role and records it", async () => {
      const old = await openInvitation("neu.admin@example.test", Role.ADMIN);
      actAs(admin);

      ok(await resendAdminInvitationAction(old.id));

      const invitations = await prisma.invitation.findMany({
        orderBy: { createdAt: "asc" },
      });
      expect(invitations).toHaveLength(2);
      const fresh = invitations.find((i) => i.id !== old.id)!;
      expect(
        invitations.find((i) => i.id === old.id)!.expiresAt.getTime(),
      ).toBe(0);
      expect(fresh).toMatchObject({
        email: "neu.admin@example.test",
        role: Role.ADMIN,
        isUsed: false,
        expiresAt: new Date(NOW.getTime() + SEVEN_DAYS),
      });
      expect(fresh.token).not.toBe(old.token);
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "neu.admin@example.test",
          text: expect.stringContaining(fresh.token),
        }),
      );

      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "INVITATION_RESENT",
          actorUserId: admin.id,
          actorRole: "ADMIN",
          objectType: "Invitation",
          objectId: fresh.id,
          subjectUserId: null,
          details: { role: "ADMIN", replacesEarlier: true },
        }),
      ]);
      expect(asText(records)).not.toMatch(/neu\.admin|token-/);
    });

    // Sign-up takes the name the admin entered from the invitation, so the
    // new one carries it on. Before, a resend dropped it.
    it.each([
      ["the name the admin entered", "Alex Admin"],
      ["no name, for an invitation sent before the name was stored", null],
    ])("keeps %s", async (_, name) => {
      const old = await openInvitation(
        "neu.admin@example.test",
        Role.ADMIN,
        name,
      );
      actAs(admin);

      ok(await resendAdminInvitationAction(old.id));

      const fresh = await prisma.invitation.findFirstOrThrow({
        where: { id: { not: old.id } },
      });
      expect(fresh).toMatchObject({
        email: "neu.admin@example.test",
        role: Role.ADMIN,
        name,
      });
      // The closed link keeps no copy of the name (data minimisation).
      expect(
        await prisma.invitation.findUniqueOrThrow({ where: { id: old.id } }),
      ).toMatchObject({ expiresAt: new Date(0), name: null });
      // The audit record names the invitation, never the person.
      expect(asText(await auditRecords())).not.toContain("Alex");
    });

    it("lets only a Hauptadmin resend a Hauptadmin invitation", async () => {
      const invitation = await openInvitation(
        "neu.owner@example.test",
        Role.OWNER,
      );

      actAs(admin);
      await expect(resendAdminInvitationAction(invitation.id)).rejects.toThrow(
        "not an owner",
      );
      expect(await prisma.invitation.count()).toBe(1);
      expect(sendMail).not.toHaveBeenCalled();
      expect(await auditRecords()).toEqual([]);

      actAs(owner);
      ok(await resendAdminInvitationAction(invitation.id));
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "INVITATION_RESENT",
        actorUserId: owner.id,
        actorRole: "OWNER",
        details: { role: "OWNER" },
      });
    });

    it("refuses a missing invitation, a Schulbegleiter and anonymous callers", async () => {
      const invitation = await openInvitation(
        "neu.admin@example.test",
        Role.ADMIN,
      );

      actAs(admin);
      expect(await resendAdminInvitationAction("no-such-invitation")).toEqual({
        ok: false,
        error: "Einladung nicht gefunden.",
      });
      actAs(sb);
      await expect(resendAdminInvitationAction(invitation.id)).rejects.toThrow(
        "not an admin",
      );
      actAs(null);
      await expect(resendAdminInvitationAction(invitation.id)).rejects.toThrow(
        "not signed in",
      );

      expect(await prisma.invitation.findMany()).toEqual([
        expect.objectContaining({ id: invitation.id, isUsed: false }),
      ]);
      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
          })
        ).expiresAt.getTime(),
      ).toBeGreaterThan(NOW.getTime());
      expect(sendMail).not.toHaveBeenCalled();
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("withdrawing an admin invitation", () => {
    it("closes the link and records the role, without the email", async () => {
      const invitation = await openInvitation(
        "neu.admin@example.test",
        Role.ADMIN,
      );
      actAs(admin);

      ok(await cancelAdminInvitationAction(invitation.id));

      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
          })
        ).expiresAt.getTime(),
      ).toBe(0);
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "INVITATION_CANCELLED",
          actorUserId: admin.id,
          actorRole: "ADMIN",
          objectType: "Invitation",
          objectId: invitation.id,
          details: { role: "ADMIN" },
        }),
      ]);
      expect(asText(records)).not.toContain("neu.admin");
    });

    // A withdrawn link needs no name (data minimisation).
    it("keeps no name on the withdrawn invitation", async () => {
      const invitation = await openInvitation(
        "neu.admin@example.test",
        Role.ADMIN,
        "Alex Admin",
      );
      actAs(admin);

      ok(await cancelAdminInvitationAction(invitation.id));

      expect(
        await prisma.invitation.findUniqueOrThrow({
          where: { id: invitation.id },
        }),
      ).toMatchObject({ expiresAt: new Date(0), name: null });
    });

    it("refuses an invitation that was already accepted", async () => {
      const invitation = await openInvitation(
        "neu.admin@example.test",
        Role.ADMIN,
      );
      await prisma.invitation.update({
        where: { id: invitation.id },
        data: { isUsed: true },
      });
      actAs(admin);

      expect(await cancelAdminInvitationAction(invitation.id)).toEqual({
        ok: false,
        error: "Eingelöste Einladungen können nicht widerrufen werden.",
      });
      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
          })
        ).expiresAt.getTime(),
      ).toBeGreaterThan(0);
      expect(await auditRecords()).toEqual([]);
    });

    it("lets only a Hauptadmin withdraw a Hauptadmin invitation", async () => {
      const invitation = await openInvitation(
        "neu.owner@example.test",
        Role.OWNER,
      );

      actAs(admin);
      await expect(cancelAdminInvitationAction(invitation.id)).rejects.toThrow(
        "not an owner",
      );
      expect(await auditRecords()).toEqual([]);

      actAs(owner);
      ok(await cancelAdminInvitationAction(invitation.id));
      expect((await auditRecords()).map((r) => r.actorUserId)).toEqual([
        owner.id,
      ]);
    });

    it("refuses a missing invitation, a Schulbegleiter and anonymous callers", async () => {
      const invitation = await openInvitation(
        "neu.admin@example.test",
        Role.ADMIN,
      );

      actAs(admin);
      expect(await cancelAdminInvitationAction("no-such-invitation")).toEqual({
        ok: false,
        error: "Einladung nicht gefunden.",
      });
      actAs(sb);
      await expect(cancelAdminInvitationAction(invitation.id)).rejects.toThrow(
        "not an admin",
      );
      actAs(null);
      await expect(cancelAdminInvitationAction(invitation.id)).rejects.toThrow(
        "not signed in",
      );

      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
          })
        ).expiresAt.getTime(),
      ).toBeGreaterThan(NOW.getTime());
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("resending a Schulbegleiter invitation", () => {
    async function invitedProfile() {
      const profile = await prisma.schoolAssistantProfile.create({
        data: { email: "neu.sb@example.test", name: "Neu Test" },
      });
      const invitation = await openInvitation(
        "neu.sb@example.test",
        Role.SCHOOL_ASSISTANT,
      );
      return { profile, invitation };
    }

    it("sends a new Schulbegleiter link and records it", async () => {
      const { profile, invitation } = await invitedProfile();
      actAs(admin);

      ok(await resendSchoolAssistantInvitationAction(profile.id));

      const fresh = await prisma.invitation.findFirstOrThrow({
        where: { id: { not: invitation.id } },
      });
      // No name: sign-up reads it from the profile.
      expect(fresh).toMatchObject({
        email: "neu.sb@example.test",
        role: Role.SCHOOL_ASSISTANT,
        name: null,
      });
      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
          })
        ).expiresAt.getTime(),
      ).toBe(0);
      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: "neu.sb@example.test" }),
      );
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "INVITATION_RESENT",
          actorUserId: admin.id,
          objectId: fresh.id,
          details: { role: "SCHOOL_ASSISTANT", replacesEarlier: true },
        }),
      ]);
      expect(asText(records)).not.toMatch(/neu\.sb|Neu Test/);
    });

    it("refuses an accepted Schulbegleiter, other roles and anonymous callers", async () => {
      const { profile } = await invitedProfile();
      const accepted = await prisma.schoolAssistantProfile.findFirstOrThrow({
        where: { userId: sb.id },
      });

      actAs(admin);
      expect(await resendSchoolAssistantInvitationAction(accepted.id)).toEqual({
        ok: false,
        error:
          "Einladung kann nicht erneut gesendet werden — bereits angenommen.",
      });
      actAs(sb);
      await expect(
        resendSchoolAssistantInvitationAction(profile.id),
      ).rejects.toThrow("not an admin");
      actAs(null);
      await expect(
        resendSchoolAssistantInvitationAction(profile.id),
      ).rejects.toThrow("not signed in");

      expect(await prisma.invitation.count()).toBe(1);
      expect(sendMail).not.toHaveBeenCalled();
      expect(await auditRecords()).toEqual([]);
    });
  });

  // The mail says "Diese Einladung ersetzt frühere Einladungen – ältere Links
  // funktionieren nicht mehr." only when a link that still worked was closed
  // (#490), and the audit record says the same. An earlier link that had
  // expired or was withdrawn is closed too, without its name, but the new one
  // replaced nothing.
  describe("saying that an earlier link was replaced", () => {
    const EMAIL = "neu.person@example.test";
    const DAY = 24 * 60 * 60 * 1000;
    const REPLACED = /Diese Einladung ersetzt frühere Einladungen/;

    const earlierLinks: [string, Date, boolean][] = [
      ["still works", new Date(NOW.getTime() + 3 * DAY), true],
      ["has expired", new Date(NOW.getTime() - DAY), false],
      ["was withdrawn", new Date(0), false],
    ];
    type Earlier = Awaited<ReturnType<typeof prisma.invitation.create>>;
    const flows: [
      string,
      Role,
      "USER_INVITED" | "INVITATION_RESENT",
      (earlier: Earlier) => Promise<unknown>,
    ][] = [
      [
        "a new admin invitation",
        Role.ADMIN,
        "USER_INVITED",
        async () =>
          ok(
            await inviteAdminUserAction({
              name: "Alex Admin",
              email: EMAIL,
              role: Role.ADMIN,
            }),
          ),
      ],
      [
        "a resent admin invitation",
        Role.ADMIN,
        "INVITATION_RESENT",
        async (earlier) => ok(await resendAdminInvitationAction(earlier.id)),
      ],
      [
        "a resent Schulbegleiter invitation",
        Role.SCHOOL_ASSISTANT,
        "INVITATION_RESENT",
        async () => {
          const profile = await prisma.schoolAssistantProfile.create({
            data: { email: EMAIL, name: "Neu Test" },
          });
          ok(await resendSchoolAssistantInvitationAction(profile.id));
        },
      ],
    ];
    const cases = flows.flatMap(([flow, role, action, send]) =>
      earlierLinks.map(
        ([state, expiresAt, replaces]) =>
          [flow, state, role, action, send, expiresAt, replaces] as const,
      ),
    );

    it.each(cases)(
      "%s after an earlier link that %s",
      async (_, __, role, action, send, expiresAt, replaces) => {
        // A withdrawn link has no name any more; an expired one still has it.
        const earlier = await prisma.invitation.create({
          data: {
            email: EMAIL,
            role,
            name:
              role === Role.ADMIN && expiresAt.getTime() > 0
                ? "Alex Admin"
                : null,
            token: `token-earlier-${role}`,
            expiresAt,
          },
        });
        actAs(admin);

        await send(earlier);

        const fresh = await prisma.invitation.findFirstOrThrow({
          where: { id: { not: earlier.id } },
        });
        expect(fresh.expiresAt).toEqual(new Date(NOW.getTime() + SEVEN_DAYS));
        expect(
          await prisma.invitation.findUniqueOrThrow({
            where: { id: earlier.id },
          }),
        ).toMatchObject({ expiresAt: new Date(0), name: null });
        expect(await auditRecords()).toEqual([
          expect.objectContaining({
            action,
            objectId: fresh.id,
            details: { role, replacesEarlier: replaces },
          }),
        ]);
        expect(sendMail).toHaveBeenCalledTimes(1);
        const mail = vi.mocked(sendMail).mock.calls[0][0];
        expect(mail.to).toBe(EMAIL);
        expect(
          [mail.text, mail.html].map((body) => REPLACED.test(body ?? "")),
        ).toEqual([replaces, replaces]);
      },
    );
  });
});
