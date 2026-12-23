import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/mail";
import { logger } from "@/lib/logger";
import { Role, SchulbegleiterStatus } from "@/generated/prisma";
import {
  createSchoolAssistantAction,
  resendSchoolAssistantInvitationAction,
} from "@/features/school-assistants/actions";
import { actAs, type TestUser } from "../session";
import { createUser, describeDb, resetDatabase } from "./helpers";

// #435: creating a Schulbegleiter saves the profile first and sends the
// invitation mail afterwards. When the mail fails, the profile stays
// (decided on 2026-12-22): the admin is told that the person was saved and
// how to send the invitation, the list shows the new person, and
// "Einladung erneut senden" then sends a working link. Before, the admin got
// the generic error, and trying again said "existiert bereits".

const NOW = new Date("2026-12-01T09:00:00.000Z");
const EMAIL = "erika.beispiel@example.test";

const INPUT = {
  name: "Erika Beispiel",
  email: EMAIL,
  leosOne: false,
  outlook: false,
  weeklyHours: null,
  zvNeuNachBescheid: false,
  zvNeuNote: null,
  introductionDay: null,
  workshops: [],
};

const NOT_SENT =
  "Erika Beispiel wurde gespeichert, aber die Einladung konnte nicht gesendet werden. Bitte „Einladung erneut senden“ nutzen.";

/**
 * A refusal as nodemailer reports an SMTP server's answer: it names the
 * recipient.
 */
function mailRefused() {
  return Object.assign(
    new Error(`550 5.1.1 <${EMAIL}>: Recipient address rejected`),
    { code: "EENVELOPE" },
  );
}

/**
 * A refusal as sendMail reports Resend's (production): Resend's name for the
 * error as the code (src/lib/mail.ts), its message quoting the address.
 */
function resendRefused() {
  return Object.assign(
    new Error(`Resend Error: Invalid \`to\` field: ${EMAIL}`),
    { code: "validation_error" },
  );
}

describeDb("creating a Schulbegleiter when the invitation mail fails", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    admin = await createUser(Role.ADMIN);
    actAs(admin);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the Schulbegleiter, says the invitation was not sent, and refreshes the list", async () => {
    vi.mocked(sendMail).mockRejectedValueOnce(mailRefused());

    const result = await createSchoolAssistantAction(INPUT);

    expect(result).toEqual({ ok: false, error: NOT_SENT });
    expect(
      await prisma.schoolAssistantProfile.findMany({
        select: { email: true, name: true, status: true },
      }),
    ).toEqual([
      {
        email: EMAIL,
        name: "Erika Beispiel",
        status: SchulbegleiterStatus.INVITATION_PENDING,
      },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/school-assistants");
  });

  it("sends a working link with „Einladung erneut senden“ afterwards", async () => {
    vi.mocked(sendMail).mockRejectedValueOnce(mailRefused());
    await createSchoolAssistantAction(INPUT);
    const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
      where: { email: EMAIL },
    });

    const resent = await resendSchoolAssistantInvitationAction(profile.id);

    expect(resent).toEqual({ ok: true, data: { success: true } });
    // One working link: the one in the mail that went out.
    const open = await prisma.invitation.findMany({
      where: { email: EMAIL, isUsed: false, expiresAt: { gt: NOW } },
    });
    expect(open).toEqual([
      expect.objectContaining({ role: Role.SCHOOL_ASSISTANT }),
    ]);
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: EMAIL,
        text: expect.stringContaining(`/onboard?token=${open[0].token}`),
      }),
    );
  });

  it.each([
    ["SMTP", mailRefused, "EENVELOPE", "Recipient address rejected"],
    ["Resend", resendRefused, "validation_error", "Invalid `to` field"],
  ])(
    "logs a refusal by %s by the error's name and code, without the address or the provider's message",
    async (_provider, refusal, code, providerText) => {
      const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
      vi.mocked(sendMail).mockRejectedValueOnce(refusal());

      await createSchoolAssistantAction(INPUT);

      const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { email: EMAIL },
      });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith(
        { errorName: "Error", errorCode: code, profileId: profile.id },
        expect.any(String),
      );
      const line = JSON.stringify(logged.mock.calls);
      expect(line).not.toContain(EMAIL);
      expect(line).not.toContain(providerText);
      expect(line).not.toContain("Erika");
    },
  );

  // The business log says what happened: USER_INVITED only for a mail that
  // went out. The audit log keeps its USER_INVITED either way: the record is
  // written with the invitation row, before the mail, and says that the row
  // was created.
  it.each([
    ["goes out", false, 1],
    ["fails", true, 0],
  ])(
    "logs the business event USER_INVITED only when the mail %s, and keeps the audit record",
    async (_what, fails, businessEvents) => {
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});
      if (fails) vi.mocked(sendMail).mockRejectedValueOnce(mailRefused());

      await createSchoolAssistantAction(INPUT);

      const invited = info.mock.calls.filter(
        ([fields]) => (fields as { event?: unknown }).event === "USER_INVITED",
      );
      expect(invited).toHaveLength(businessEvents);
      expect(
        await prisma.auditLog.count({ where: { action: "USER_INVITED" } }),
      ).toBe(1);
    },
  );
});
