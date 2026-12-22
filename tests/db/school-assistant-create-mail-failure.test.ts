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

/** A refusal as an SMTP server words it: it names the recipient. */
function mailRefused() {
  return Object.assign(
    new Error(`550 5.1.1 <${EMAIL}>: Recipient address rejected`),
    { code: "EENVELOPE" },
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

  it("logs the failure by the error's name and code, without the address or the provider's message", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.mocked(sendMail).mockRejectedValueOnce(mailRefused());

    await createSchoolAssistantAction(INPUT);

    const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
      where: { email: EMAIL },
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      { errorName: "Error", errorCode: "EENVELOPE", profileId: profile.id },
      expect.any(String),
    );
    const line = JSON.stringify(logged.mock.calls);
    expect(line).not.toContain(EMAIL);
    expect(line).not.toContain("Recipient address rejected");
    expect(line).not.toContain("Erika");
  });
});
