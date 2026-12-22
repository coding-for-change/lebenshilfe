import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import {
  createEventAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import { removeAdminUserAction } from "@/features/users/actions";
import { createWorkEventAsAdminAction } from "@/features/children/actions";
import { deleteSchoolAssistantAction } from "@/features/school-assistants/actions";
import { DELETION_CONFIRMATION_PHRASE } from "@/features/school-assistants/schemas";
import { actAs } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The audit log is append-only as far as the app can see to it (see also
// tests/unit/append-only.test.ts): the migrated database has no foreign key
// or trigger that could remove or change a record, and deleting the people
// and entries a record is about leaves it exactly as it was.
//
// What only the database can enforce: the app's database user can still
// UPDATE and DELETE audit_log rows until it is limited to INSERT and SELECT
// on that table (issue #96).

describeDb("audit log: append-only in the database", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("has no foreign key from or to the audit log", async () => {
    const keys = await prisma.$queryRawUnsafe<unknown[]>(
      `SELECT CONSTRAINT_NAME, TABLE_NAME, REFERENCED_TABLE_NAME
         FROM information_schema.REFERENTIAL_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = DATABASE()
          AND (TABLE_NAME = 'audit_log' OR REFERENCED_TABLE_NAME = 'audit_log')`,
    );
    expect(keys).toEqual([]);
  });

  it("has no trigger that writes to the audit log or fires on it", async () => {
    const triggers = await prisma.$queryRawUnsafe<unknown[]>(
      `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE
         FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA = DATABASE()
          AND (EVENT_OBJECT_TABLE = 'audit_log'
               OR ACTION_STATEMENT LIKE '%audit_log%')`,
    );
    expect(triggers).toEqual([]);
  });

  it("keeps every record unchanged when the people and entries it names are deleted", async () => {
    const owner = await createUser(Role.OWNER);
    const admin = await createUser(Role.ADMIN);
    const { user: sb, profile } = await createSchoolAssistant();
    const child = await createChild();
    await assign(child.id, profile.id, 0);

    // Records by the Schulbegleiter and by the admin, about both of them.
    actAs(sb);
    ok(
      await createEventAction({
        type: "WORK",
        date: "2026-11-02",
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      }),
    );
    const entry = await prisma.event.findFirstOrThrow();
    ok(await deleteEventAction(entry.id));
    actAs(admin);
    ok(
      await createWorkEventAsAdminAction({
        childId: child.id,
        profileId: profile.id,
        date: "2026-11-03",
        startTime: "08:00",
        endTime: "12:00",
      }),
    );
    const before = await auditRecords();
    expect(before.map((r) => r.actorUserId)).toEqual([sb.id, sb.id, admin.id]);

    // The Schulbegleiter goes with their entries, then the admin.
    ok(
      await deleteSchoolAssistantAction(profile.id, {
        confirmation: DELETION_CONFIRMATION_PHRASE,
      }),
    );
    actAs(owner);
    ok(await removeAdminUserAction(admin.id));

    expect(await prisma.event.count()).toBe(0);
    expect(
      await prisma.user.count({ where: { id: { in: [sb.id, admin.id] } } }),
    ).toBe(0);
    const after = await auditRecords();
    // The earlier records are untouched; the deletions only added records.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length).map((r) => r.action)).toEqual([
      "SCHOOL_ASSISTANT_DELETED",
      "SIGNATURE_FILES_DELETED",
      "USER_REMOVED",
    ]);
  });
});
