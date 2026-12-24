import { randomUUID } from "node:crypto";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { ChildrenFacade } from "@/features/children/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { EventType, Role, SchulbegleiterStatus } from "@/generated/prisma";
import { auth } from "@/lib/auth";
import { entryVersion } from "@/lib/entry-version";
import { prisma } from "@/lib/prisma";
import {
  CHILD,
  COST_BEARER,
  HAUPTADMIN,
  OTHER_CHILD,
  OTHER_SCHOOL_DAY,
  PASSWORD,
  SCHOOL,
  SCHOOL_DAY,
  SCHULBEGLEITER,
} from "./test-data";

// The end-to-end test data, written straight into the E2E database. Runs in
// the Playwright worker with the app's environment (playwright.config.ts puts
// it into process.env), so `auth` and `prisma` are the app's own. Passwords
// and the TOTP secret are stored by Better Auth's own code, exactly as a real
// sign-up and 2FA set-up store them:
// - hashPassword is the hasher Better Auth uses when none is configured
//   (src/lib/auth.ts configures none);
// - symmetricEncrypt with the app's secret is what the twoFactor plugin does.
//
// Users are written as rows rather than signed up through the API: sign-up
// requires an invitation and checks the password against Have I Been Pwned,
// a request to the internet on every test.

/**
 * Empties every table except Prisma's migration history.
 * (The same as resetDatabase() in tests/db/helpers.ts, which imports Vitest.)
 */
async function resetDatabase() {
  const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations'",
  );
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    for (const { name } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM \`${name}\``);
    }
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
  });
}

/** A user with an email-and-password account, as Better Auth's sign-up stores it. */
async function createUser(
  person: { name: string; email: string },
  role: Role,
  twoFactorEnabled: boolean,
) {
  const id = randomUUID();
  return prisma.user.create({
    data: {
      id,
      name: person.name,
      email: person.email,
      emailVerified: true,
      role,
      twoFactorEnabled,
      // Set up 2FA counts as finished: the backup codes are confirmed as
      // saved.
      twoFactorBackupCodesConfirmedAt: twoFactorEnabled ? new Date() : null,
      accounts: {
        create: {
          id: randomUUID(),
          providerId: "credential",
          accountId: id,
          password: await hashPassword(PASSWORD),
        },
      },
    },
  });
}

/** A verified TOTP enrolment, as Better Auth's twoFactor plugin stores it. */
async function enrolTotp(
  userId: string,
  secret: string,
  backupCodes: string[],
) {
  const { secretConfig } = await auth.$context;
  await prisma.twoFactor.create({
    data: {
      id: randomUUID(),
      userId,
      secret: await symmetricEncrypt({ key: secretConfig, data: secret }),
      backupCodes: await symmetricEncrypt({
        key: secretConfig,
        data: JSON.stringify(backupCodes),
      }),
      verified: true,
    },
  });
}

export type Seeded = Awaited<ReturnType<typeof seed>>;

/**
 * Empties the database and writes the fixed test data: the Hauptadmin with
 * 2FA, a Schulbegleiter, a school, a cost bearer, and a child the
 * Schulbegleiter is assigned to on Monday to Friday, with a Stundenplan.
 */
export async function seed() {
  await resetDatabase();

  const hauptadmin = await createUser(HAUPTADMIN, Role.OWNER, true);
  await enrolTotp(hauptadmin.id, HAUPTADMIN.totpSecret, [
    ...HAUPTADMIN.backupCodes,
  ]);

  const schulbegleiter = await createUser(
    SCHULBEGLEITER,
    Role.SCHOOL_ASSISTANT,
    false,
  );
  const profile = await prisma.schoolAssistantProfile.create({
    data: {
      userId: schulbegleiter.id,
      email: SCHULBEGLEITER.email,
      name: SCHULBEGLEITER.name,
      status: SchulbegleiterStatus.ACCEPTED,
    },
  });

  const school = await prisma.school.create({ data: { name: SCHOOL } });
  const costBearer = await prisma.kostentraeger.create({
    data: { name: COST_BEARER },
  });
  const child = await prisma.child.create({
    data: {
      firstName: CHILD.firstName,
      lastName: CHILD.lastName,
      schoolId: school.id,
      kostentraegerId: costBearer.id,
    },
  });

  // Monday (0) to Friday (4), from 1900 on: a Zuweisung and a Stundenplan
  // version per school day, each with one block.
  const validFrom = new Date("1900-01-01T00:00:00.000Z");
  for (const weekday of [0, 1, 2, 3, 4]) {
    const version = {
      childId: child.id,
      weekday,
      validFrom,
      blocks: { create: { ...SCHOOL_DAY } },
    };
    await prisma.assignmentPlan.create({
      data: { ...version, profileId: profile.id },
    });
    await prisma.schedulePlan.create({ data: version });
  }

  return { hauptadmin, schulbegleiter, profile, child };
}

/**
 * A work entry for the child that a Schulbegleiter recorded and signed on
 * `date` ("YYYY-MM-DD"): by default the seeded Schulbegleiter, during the
 * school day. Named the way the app names signatures. No image is uploaded:
 * the key points at nothing in S3. That is enough for an export without
 * embedded signatures (the dialog's default); one with them would skip the
 * missing image and leave the cell empty, so a test of that needs to upload a
 * PNG first.
 */
export async function addSignedWorkEntry(
  seeded: Seeded,
  date: string,
  entry: { userId?: string; startTime?: string; endTime?: string } = {},
) {
  const userId = entry.userId ?? seeded.schulbegleiter.id;
  return prisma.event.create({
    data: {
      type: EventType.WORK,
      userId,
      childId: seeded.child.id,
      date: new Date(`${date}T00:00:00.000Z`),
      startTime: entry.startTime ?? SCHOOL_DAY.startTime,
      endTime: entry.endTime ?? SCHOOL_DAY.endTime,
      signatureKey: `signatures/events/${userId}/${randomUUID()}.png`,
    },
  });
}

/**
 * The Hauptadmin's correction of a signed entry, made by the app's own code
 * (the facade behind "Eintrag bearbeiten" in the child's Historie): the
 * signed entry is replaced by an unsigned one that waits for the
 * Schulbegleiter's confirmation. For a test whose subject is what follows;
 * the screen itself is tested in e2e/admin/correction.spec.ts.
 */
export async function addAdminCorrection(
  seeded: Seeded,
  entry: { id: string; updatedAt: Date },
  change: { startTime?: string; endTime?: string },
) {
  return ChildrenFacade.updateWorkEventAsAdmin(
    { userId: seeded.hauptadmin.id, role: seeded.hauptadmin.role },
    entry.id,
    { version: entryVersion(entry), ...change },
  );
}

/**
 * The Hauptadmin's new entry for the seeded Schulbegleiter on `date`
 * ("YYYY-MM-DD"), 14:00–15:00 after the school day, made by the app's own
 * code (the facade behind "Eintrag" in the child's Historie): unsigned, it
 * waits for the Schulbegleiter's confirmation.
 */
export async function addAdminEntry(seeded: Seeded, date: string) {
  return ChildrenFacade.createWorkEventAsAdmin(
    { userId: seeded.hauptadmin.id, role: seeded.hauptadmin.role },
    {
      childId: seeded.child.id,
      profileId: seeded.profile.id,
      date,
      startTime: "14:00",
      endTime: "15:00",
    },
  );
}

/**
 * The Hauptadmin deletes an entry, by the app's own code (the facade behind
 * "Löschen" in the child's Historie): it is withdrawn and no longer billed.
 */
export async function deleteAsAdmin(seeded: Seeded, entry: { id: string }) {
  return ChildrenFacade.deleteWorkEventAsAdmin(
    { userId: seeded.hauptadmin.id, role: seeded.hauptadmin.role },
    entry.id,
  );
}

/**
 * A Schulbegleiter with an account and a profile, but no assignment: the
 * test adds what it needs. Returns the user.
 */
export async function addSchulbegleiter(person: {
  name: string;
  email: string;
}) {
  const user = await createUser(person, Role.SCHOOL_ASSISTANT, false);
  await prisma.schoolAssistantProfile.create({
    data: {
      userId: user.id,
      email: person.email,
      name: person.name,
      status: SchulbegleiterStatus.ACCEPTED,
    },
  });
  return user;
}

/**
 * A Schulbegleiter whose invitation is still open: a profile without an
 * account, as the Schulbegleiter wizard leaves them until they sign up. The
 * invitation itself is left out, since no test opens it. Returns the
 * profile.
 */
export async function addInvitedSchulbegleiter(person: {
  name: string;
  email: string;
}) {
  return prisma.schoolAssistantProfile.create({
    data: {
      userId: null,
      email: person.email,
      name: person.name,
      status: SchulbegleiterStatus.INVITATION_PENDING,
    },
  });
}

/**
 * An admin (role ADMIN) who has not set up two-factor authentication yet, as
 * an accepted invitation leaves them. Returns the user.
 */
export async function addAdminWithoutTwoFactor(person: {
  name: string;
  email: string;
}) {
  return createUser(person, Role.ADMIN, false);
}

/**
 * A second child (OTHER_CHILD) at the seeded child's school and cost bearer,
 * with a Stundenplan on Monday to Friday (OTHER_SCHOOL_DAY) and no
 * Zuweisung. Returns the child.
 */
export async function addOtherChild(seeded: Seeded) {
  const child = await prisma.child.create({
    data: {
      firstName: OTHER_CHILD.firstName,
      lastName: OTHER_CHILD.lastName,
      schoolId: seeded.child.schoolId,
      kostentraegerId: seeded.child.kostentraegerId,
    },
  });
  // A Stundenplan version per school day from 1900 on, as seed() writes it.
  const validFrom = new Date("1900-01-01T00:00:00.000Z");
  for (let weekday = 0; weekday <= 4; weekday += 1) {
    await prisma.schedulePlan.create({
      data: {
        childId: child.id,
        weekday,
        validFrom,
        blocks: { create: { ...OTHER_SCHOOL_DAY } },
      },
    });
  }
  return child;
}

/**
 * A Vertretung an admin planned for the seeded Schulbegleiter: on `date`
 * ("YYYY-MM-DD"), from `startTime` to `endTime`, for another Schulbegleiter
 * (an invited profile) whose Zuweisung that day is all of the child's
 * Stundenplan. The time must lie in the child's Stundenplan, or the
 * Vertretung has nothing to cover and the Schulbegleiter doesn't see it.
 */
export async function addPlannedVertretung(
  seeded: Seeded,
  childId: string,
  block: { date: string; startTime: string; endTime: string },
) {
  const date = new Date(`${block.date}T00:00:00.000Z`);
  const replaced = await prisma.schoolAssistantProfile.create({
    data: {
      userId: null,
      email: `vertreten-${randomUUID()}@example.test`,
      name: "Vertretene Person",
      status: SchulbegleiterStatus.INVITATION_PENDING,
    },
  });
  await prisma.assignmentDay.create({
    data: {
      childId,
      profileId: replaced.id,
      date,
      blocks: { create: { startTime: null, endTime: null } },
    },
  });
  return prisma.vertretung.create({
    data: {
      childId,
      date,
      replacedProfileId: replaced.id,
      substituteProfileId: seeded.profile.id,
      startTime: block.startTime,
      endTime: block.endTime,
    },
  });
}

/** A 1×1 PNG, as the signature pad would send it. */
const SIGNATURE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mPg5OT+DwABWQEd7sTmOQAAAABJRU5ErkJggg==";

/**
 * The seeded Schulbegleiter's Vertretung by a typed child name, sent by the
 * app's own code (the facade behind "Neuer Eintrag" → "Vertretung"), with a
 * signature image in S3. For a test whose subject is what an admin does
 * with it; the form itself is tested in
 * e2e/schulbegleiter/vertretung-by-name.spec.ts.
 */
export async function addVertretungByName(
  seeded: Seeded,
  entry: {
    childNameText: string;
    date: string;
    startTime: string;
    endTime: string;
  },
) {
  return VertretungRequestsFacade.create(
    { userId: seeded.schulbegleiter.id, role: seeded.schulbegleiter.role },
    { ...entry, signaturePngBase64: SIGNATURE_PNG },
  );
}
