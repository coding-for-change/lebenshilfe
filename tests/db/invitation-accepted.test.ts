import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import { INVITE_TOKEN_HEADER } from "@/lib/invite-token";
import { describeDb, resetDatabase } from "./helpers";

// Signing up with an invitation marks it used and closes the email's other
// open invitations. The INVITATION_ACCEPTED record follows, like every
// sign-in event: if it cannot be written, that is logged, and the invitation
// is used anyway (review of #380, Y2). Before, a failed record rolled the
// invitation updates back, so the admin list showed it as still open.

vi.mock("@/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit")>()),
  recordAudit: vi.fn(async () => {
    throw new Error("audit log unavailable");
  }),
}));

const EMAIL = "neu@example.test";

describeDb("audit log: accepted invitation when the log fails", () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the invitation and closes the others, even without the record", async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const used = await prisma.invitation.create({
      data: { email: EMAIL, token: "invite-used", role: Role.ADMIN, expiresAt },
    });
    const other = await prisma.invitation.create({
      data: {
        email: EMAIL,
        token: "invite-other",
        role: Role.ADMIN,
        expiresAt,
      },
    });
    // Better Auth's leaked-password check (haveIBeenPwned) calls out.
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));
    const headers = new Headers({ [INVITE_TOKEN_HEADER]: used.token });

    const { user } = await auth.api.signUpEmail({
      body: { email: EMAIL, password: "ein-sehr-langes-passwort", name: "Neu" },
      headers,
    });

    expect(user.email).toBe(EMAIL);
    const invitations = await prisma.invitation.findMany();
    expect(
      Object.fromEntries(
        invitations.map((i) => [
          i.id,
          { isUsed: i.isUsed, open: i.expiresAt > new Date() },
        ]),
      ),
    ).toEqual({
      [used.id]: { isUsed: true, open: true },
      [other.id]: { isUsed: false, open: false },
    });
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
