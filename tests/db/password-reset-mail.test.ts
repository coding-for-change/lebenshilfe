import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { sendMail } from "@/lib/mail";
import { Role } from "@/generated/prisma";
import { captureServerLog } from "../server-log";
import { createUser, describeDb, resetDatabase } from "./helpers";

// A password-reset mail goes out after the reset request has answered
// (src/lib/auth.ts), so a failed send reaches nobody but the server log. The
// mail provider's error names the recipient: the line says that the mail
// failed, with the error's name and code, never the address.

const ADDRESS = "testperson@example.org";
const RESET_MAIL_FAILED = "[auth] could not send the reset mail";
// The stack's frames, without the message at its top.
const FRAMES = expect.stringMatching(/^\s*at \S/);

let log: ReturnType<typeof captureServerLog>;

describeDb("password-reset mail", () => {
  beforeEach(async () => {
    await resetDatabase();
    log = captureServerLog(logger);
  });
  afterEach(() => {
    log.stop();
  });

  async function requestResetWhileSendFails(error: unknown) {
    await createUser(Role.SCHOOL_ASSISTANT, { email: ADDRESS });
    vi.mocked(sendMail).mockRejectedValueOnce(error);
    await auth.api.requestPasswordReset({
      body: { email: ADDRESS, redirectTo: "/reset-password" },
    });
    await vi.waitFor(() =>
      expect(log.parsed().map((line) => line.msg)).toContain(RESET_MAIL_FAILED),
    );
    expect(vi.mocked(sendMail)).toHaveBeenCalledWith(
      expect.objectContaining({ to: ADDRESS }),
    );
    return log.lines.join("\n");
  }

  it("logs a refused recipient without the address", async () => {
    // nodemailer's error when the mail server refuses the recipient.
    const refusal = Object.assign(
      new Error(
        `Can't send mail - all recipients were rejected: 550 5.1.1 <${ADDRESS}>: Recipient address rejected`,
      ),
      {
        code: "EENVELOPE",
        response: `550 5.1.1 <${ADDRESS}>: Recipient address rejected`,
        responseCode: 550,
        command: "RCPT TO",
        rejected: [ADDRESS],
      },
    );

    const written = await requestResetWhileSendFails(refusal);

    expect(written).not.toContain("testperson");
    expect(written).not.toContain("example.org");
    expect(log.parsed()).toContainEqual(
      expect.objectContaining({
        msg: RESET_MAIL_FAILED,
        err: {
          type: "Error",
          code: "EENVELOPE",
          responseCode: 550,
          stack: FRAMES,
        },
      }),
    );
  });

  it("logs a mail Resend refused without the address, with Resend's code", async () => {
    // What sendMail throws when Resend refuses the mail (src/lib/mail.ts).
    const refusal = Object.assign(
      new Error(`Resend Error: ${ADDRESS} is not a valid recipient.`),
      { code: "validation_error" },
    );

    const written = await requestResetWhileSendFails(refusal);

    expect(written).not.toContain("testperson");
    expect(written).not.toContain("example.org");
    expect(log.parsed()).toContainEqual(
      expect.objectContaining({
        msg: RESET_MAIL_FAILED,
        err: { type: "Error", code: "validation_error", stack: FRAMES },
      }),
    );
  });
});
