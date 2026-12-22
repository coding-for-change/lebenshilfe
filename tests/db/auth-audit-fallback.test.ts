import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hashPassword } from "better-auth/crypto";
import { auth } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { Prisma, Role } from "@/generated/prisma/client";
import { describeDb, resetDatabase } from "./helpers";

// When a sign-in event cannot be written to the audit log, the sign-in goes
// through as it would have, and the server log gets one line instead: a fixed
// message for alerts to match on, the fields the record would have held, and
// the error's name and code (src/lib/auth-audit.ts). A
// PrismaClientValidationError prints the arguments of the call, so its message
// must not reach the log.

vi.mock("@/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit")>()),
  recordAudit: vi.fn(),
}));

const PASSWORD = "ein-sehr-langes-test-passwort";
const BROWSER = "Mozilla/5.0 (audit fallback test)";
const MARKER = "MARKER-3c1e-validation-message";
const FALLBACK = "[audit-fallback] could not record a sign-in event";

async function createAccount() {
  const id = randomUUID();
  const email = `${id}@example.test`;
  await prisma.user.create({
    data: {
      id,
      email,
      name: "Test",
      role: Role.SCHOOL_ASSISTANT,
      emailVerified: true,
    },
  });
  await prisma.account.create({
    data: {
      id: randomUUID(),
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(PASSWORD),
    },
  });
  return { id, email };
}

function signIn(email: string, password = PASSWORD) {
  return auth.api.signInEmail({
    body: { email, password },
    headers: new Headers({
      "x-forwarded-for": "203.0.113.40",
      "user-agent": BROWSER,
    }),
    returnHeaders: true,
  });
}

describeDb("audit log: sign-in when the record cannot be written", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.mocked(recordAudit).mockRejectedValue(
      new Prisma.PrismaClientValidationError(
        `Invalid \`prisma.auditLog.createMany()\` invocation: { userAgent: "${MARKER}" }`,
        { clientVersion: "6" },
      ),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("signs in, and logs the record with the error's name instead of the error", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    const account = await createAccount();

    const { response } = await signIn(account.email);

    expect(response.user.id).toBe(account.id);
    const session = await prisma.session.findFirstOrThrow({
      where: { userId: account.id },
    });
    expect(await prisma.auditLog.count()).toBe(0);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      {
        createdAt: expect.any(Date),
        actorUserId: account.id,
        actorRole: Role.SCHOOL_ASSISTANT,
        action: "SIGN_IN_SUCCEEDED",
        objectType: "Session",
        objectId: session.id,
        childId: null,
        subjectUserId: account.id,
        ipAddress: "203.0.113.40",
        userAgent: BROWSER,
        details: { method: "password", secondFactor: false },
        errorName: "PrismaClientValidationError",
        errorCode: null,
      },
      FALLBACK,
    );
    expect(inspect(logged.mock.calls, { depth: 10 })).not.toContain(MARKER);
  });

  it("refuses a wrong password as before, and logs the failed sign-in", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    const account = await createAccount();

    await expect(
      signIn(account.email, "falsches-passwort-123"),
    ).rejects.toThrow("Invalid email or password");

    expect(await prisma.session.count()).toBe(0);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SIGN_IN_FAILED",
        actorUserId: account.id,
        subjectUserId: account.id,
        ipAddress: "203.0.113.40",
        userAgent: BROWSER,
        details: { stage: "password", reason: "INVALID_EMAIL_OR_PASSWORD" },
        errorName: "PrismaClientValidationError",
        errorCode: null,
      }),
      FALLBACK,
    );
    expect(logged.mock.calls[0][0]).not.toHaveProperty("err");
    expect(inspect(logged.mock.calls, { depth: 10 })).not.toContain(MARKER);
  });
});
