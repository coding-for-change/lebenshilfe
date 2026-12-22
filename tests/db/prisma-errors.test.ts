import { beforeEach, expect, it } from "vitest";
import { Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  duplicateKeyError,
  errorData,
  valueTooLongError,
} from "../prisma-errors";
import {
  createAbsence,
  createChild,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// The errors in tests/prisma-errors.ts, which unit tests use in place of a
// database, are the ones a real MySQL gives through Prisma 7.

/** The error that `operation` rejects with. */
async function rejectionOf(operation: Promise<unknown>): Promise<unknown> {
  return operation.then(
    () => {
      throw new Error("The database accepted the write.");
    },
    (error: unknown) => error,
  );
}

describeDb("Prisma 7's errors for a refusal by MySQL", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("a second row on a unique index (P2002) names the index", async () => {
    const child = await createChild();
    await createAbsence(child.id, { date: "2026-11-02" });

    const error = await rejectionOf(
      createAbsence(child.id, { date: "2026-11-02" }),
    );

    expect(errorData(error)).toEqual(
      errorData(
        duplicateKeyError({
          modelName: "ChildAbsence",
          table: "child_absence",
          index: "child_absence_childId_date_key",
          value: `${child.id}-2026-11-02`,
        }),
      ),
    );
  });

  it("a second row with the same primary key (P2002) names PRIMARY", async () => {
    const child = await createChild();
    await createAbsence(child.id, { id: "absence-1", date: "2026-11-02" });

    const error = await rejectionOf(
      createAbsence(child.id, { id: "absence-1", date: "2026-11-03" }),
    );

    expect(errorData(error)).toEqual(
      errorData(
        duplicateKeyError({
          modelName: "ChildAbsence",
          table: "child_absence",
          index: "PRIMARY",
          value: "absence-1",
        }),
      ),
    );
  });

  // Prisma 6's meta had only the model and the index. Prisma 7's quotes
  // MySQL's message, with the refused value: the logger must not write it
  // (src/lib/logger.test.ts).
  it("a duplicate email (P2002) carries the email in meta", async () => {
    await createUser(Role.ADMIN, { email: "sam@example.test" });

    const error = await rejectionOf(
      createUser(Role.ADMIN, { email: "sam@example.test" }),
    );

    expect(errorData(error)).toEqual(
      errorData(
        duplicateKeyError({
          modelName: "User",
          table: "user",
          index: "user_email_key",
          value: "sam@example.test",
        }),
      ),
    );
    expect(JSON.stringify(error)).toContain("sam@example.test");
  });

  it("a value longer than its column (P2000) names the column", async () => {
    const error = await rejectionOf(
      prisma.auditLog.create({ data: { action: "A".repeat(65) } }),
    );

    expect(errorData(error)).toEqual(
      errorData(valueTooLongError({ modelName: "AuditLog", column: "action" })),
    );
  });
});
