import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// tests/setup.ts replaces @/lib/mail for every test; this file tests the real
// module. Both ways out are mocked at their boundary: Resend (production) and
// nodemailer (SMTP, the local mail catcher in development). The module picks
// one when it loads, from the environment, so each test loads it afresh.
vi.unmock("@/lib/mail");

const mail = vi.hoisted(() => ({
  transports: [] as unknown[],
  smtpSend: vi.fn<(message: unknown) => Promise<unknown>>(),
  resendKeys: [] as string[],
  resendSend: vi.fn<
    (message: unknown) => Promise<{
      data: unknown;
      error: { message: string; name?: string } | null;
    }>
  >(),
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: unknown) => {
      mail.transports.push(options);
      return { sendMail: mail.smtpSend };
    },
  },
}));

vi.mock("resend", () => ({
  Resend: class {
    constructor(key: string) {
      mail.resendKeys.push(key);
    }
    emails = { send: mail.resendSend };
  },
}));

const SETTINGS = ["RESEND_API_KEY", "SMTP_HOST", "SMTP_PORT", "EMAIL_FROM"];

/** The real module, loaded with these settings (the others empty). */
async function loadMail(env: Partial<Record<string, string>> = {}) {
  for (const name of SETTINGS) vi.stubEnv(name, env[name] ?? "");
  vi.resetModules();
  return import("@/lib/mail");
}

const MESSAGE = {
  to: "person@example.test",
  subject: "Einladung",
  text: "Hallo",
  html: "<p>Hallo</p>",
};

beforeEach(() => {
  mail.transports.length = 0;
  mail.resendKeys.length = 0;
  mail.smtpSend.mockReset();
  mail.smtpSend.mockResolvedValue({ messageId: "<smtp-1@example.test>" });
  mail.resendSend.mockReset();
  mail.resendSend.mockResolvedValue({ data: { id: "resend-1" }, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("with a Resend API key", () => {
  const RESEND = { RESEND_API_KEY: "re_test_key" };

  it("sends through Resend, from EMAIL_FROM, and returns Resend's answer", async () => {
    const { sendMail } = await loadMail({
      ...RESEND,
      EMAIL_FROM: "Team <team@example.test>",
    });

    await expect(sendMail(MESSAGE)).resolves.toEqual({ id: "resend-1" });

    expect(mail.resendKeys).toEqual(["re_test_key"]);
    expect(mail.resendSend.mock.calls).toEqual([
      [{ from: "Team <team@example.test>", ...MESSAGE }],
    ]);
    expect(mail.smtpSend).not.toHaveBeenCalled();
  });

  it("uses the caller's sender first, then EMAIL_FROM, then noreply@lebenshilfe.local", async () => {
    const { sendMail } = await loadMail({
      ...RESEND,
      EMAIL_FROM: "team@example.test",
    });
    await sendMail({ ...MESSAGE, from: "admin@example.test" });

    const { sendMail: sendWithoutSetting } = await loadMail(RESEND);
    await sendWithoutSetting(MESSAGE);

    expect(
      mail.resendSend.mock.calls.map(
        ([message]) => (message as { from: string }).from,
      ),
    ).toEqual(["admin@example.test", "noreply@lebenshilfe.local"]);
  });

  it("sends a text-only mail with the text as its HTML, and never leaves a part undefined", async () => {
    const { sendMail } = await loadMail(RESEND);

    await sendMail({ to: MESSAGE.to, subject: "a", text: "Nur Text" });
    await sendMail({ to: MESSAGE.to, subject: "b", html: "<p>Nur HTML</p>" });
    await sendMail({ to: MESSAGE.to, subject: "c" });

    expect(
      mail.resendSend.mock.calls.map(([message]) => {
        const { text, html } = message as { text: unknown; html: unknown };
        return { text, html };
      }),
    ).toEqual([
      { text: "Nur Text", html: "Nur Text" },
      { text: "", html: "<p>Nur HTML</p>" },
      { text: "", html: "" },
    ]);
  });

  it("throws Resend's error, instead of returning as if the mail had gone out", async () => {
    const { sendMail } = await loadMail(RESEND);
    mail.resendSend.mockResolvedValueOnce({
      data: null,
      error: { message: "Invalid `to` field.", name: "validation_error" },
    });

    // Resend's name for the error is the code, which the server log keeps
    // (errorFields in src/lib/logger.ts); the message is not logged.
    await expect(sendMail(MESSAGE)).rejects.toMatchObject({
      message: "Resend Error: Invalid `to` field.",
      code: "validation_error",
    });
    expect(mail.smtpSend).not.toHaveBeenCalled();
  });
});

describe("without a Resend API key", () => {
  it("sends through SMTP at SMTP_HOST and SMTP_PORT, and returns the transport's answer", async () => {
    const { sendMail } = await loadMail({
      SMTP_HOST: "mailpit",
      SMTP_PORT: "2525",
      EMAIL_FROM: "team@example.test",
    });

    await expect(sendMail(MESSAGE)).resolves.toEqual({
      messageId: "<smtp-1@example.test>",
    });

    // Host and port only: whether a named host needs TLS is open (#448).
    expect(mail.transports).toEqual([
      expect.objectContaining({ host: "mailpit", port: 2525 }),
    ]);
    expect(mail.smtpSend.mock.calls).toEqual([
      [{ from: "team@example.test", ...MESSAGE }],
    ]);
    expect(mail.resendKeys).toEqual([]);
    expect(mail.resendSend).not.toHaveBeenCalled();
  });

  it("goes to the local mail catcher on 127.0.0.1:1025 by default, from noreply@lebenshilfe.local", async () => {
    const { sendMail } = await loadMail();

    await sendMail({ to: MESSAGE.to, subject: "Hinweis", text: "Nur Text" });

    expect(mail.transports).toEqual([
      { host: "127.0.0.1", port: 1025, secure: false },
    ]);
    expect(mail.smtpSend.mock.calls).toEqual([
      [
        {
          from: "noreply@lebenshilfe.local",
          to: MESSAGE.to,
          subject: "Hinweis",
          text: "Nur Text",
          html: undefined,
        },
      ],
    ]);
  });

  it("passes a failed delivery on to the caller", async () => {
    const { sendMail } = await loadMail();
    mail.smtpSend.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));

    await expect(sendMail(MESSAGE)).rejects.toThrow("ECONNREFUSED");
  });
});
