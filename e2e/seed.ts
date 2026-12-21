import { randomUUID } from "node:crypto";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { EventType, Role, SchulbegleiterStatus } from "@/generated/prisma";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { runPlanBackfill } from "../scripts/plan-backfill";
import {
  CHILD,
  COST_BEARER,
  HAUPTADMIN,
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

  // Monday (0) to Friday (4).
  for (let weekday = 0; weekday <= 4; weekday += 1) {
    await prisma.childAssignment.create({
      data: {
        childId: child.id,
        profileId: profile.id,
        weekday,
        ...SCHOOL_DAY,
      },
    });
    await prisma.schedule.create({
      data: { childId: child.id, weekday, ...SCHOOL_DAY },
    });
  }
  // The same week as Stundenplan blocks (#516), as the migration maps it.
  await runPlanBackfill(prisma);

  return { hauptadmin, schulbegleiter, profile, child };
}

/**
 * A work entry the Schulbegleiter recorded and signed on `date`
 * ("YYYY-MM-DD") during the school day, named the way the app names
 * signatures. No image is uploaded: the key points at nothing in S3. That is
 * enough for an export without embedded signatures (the dialog's default);
 * one with them would skip the missing image and leave the cell empty, so a
 * test of that needs to upload a PNG first.
 */
export async function addSignedWorkEntry(seeded: Seeded, date: string) {
  const userId = seeded.schulbegleiter.id;
  return prisma.event.create({
    data: {
      type: EventType.WORK,
      userId,
      childId: seeded.child.id,
      date: new Date(`${date}T00:00:00.000Z`),
      ...SCHOOL_DAY,
      signatureKey: `signatures/events/${userId}/${randomUUID()}.png`,
    },
  });
}
