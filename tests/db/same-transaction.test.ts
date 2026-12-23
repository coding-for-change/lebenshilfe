import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { PendingRequestKind, Role } from "@/generated/prisma";
import {
  createSickDayAsAdminAction,
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
  updateAbsenceNoteAction,
  updateSickDayAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
  deleteEventAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import {
  createVertretungRequestAction,
  deleteOwnVertretungAction,
  deleteOwnVertretungRequestAction,
  rejectIndirectRequestAction,
  rejectVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import {
  cancelAdminInvitationAction,
  inviteAdminUserAction,
  promoteUserToOwnerAction,
  removeAdminUserAction,
  resendAdminInvitationAction,
  resetUserTwoFactorAction,
  unlockUserTwoFactorAction,
} from "@/features/users/actions";
import { deleteSchoolAssistantAction } from "@/features/school-assistants/actions";
import {
  addHolidayEntryAction,
  createHolidayPlanAction,
  deleteHolidayEntryAction,
  deleteHolidayPlanAction,
  updateHolidayEntryAction,
  updateHolidayPlanAction,
} from "@/features/holiday-plans/actions";
import {
  assignHolidayPlanAction,
  createSchoolAction,
  updateSchoolAction,
} from "@/features/schools/actions";
import { DELETION_CONFIRMATION_PHRASE } from "@/features/school-assistants/schemas";
import type { ActionResult } from "@/lib/action-result";
import { actAs } from "../session";
import {
  SIGNATURE,
  assign,
  createAbsence,
  createChild,
  createEntry,
  createHolidayPlan,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  shownVersion,
  shownEntries,
  asShown,
} from "./helpers";

// The audit record is written in the transaction of the change: the change
// and its record commit together or not at all.
//
// The mock below lets recordAudit fail in two places:
// - "before": before it writes. Nothing may be changed (fails closed).
// - "after": right after it wrote the record of the change. If the record (or
//   the change) was written outside the change's transaction, for example
//   with the global `prisma` instead of `tx`, it stays in the database when
//   the transaction rolls back, and the snapshot comparison catches it.
const audit = vi.hoisted(() => ({
  failure: "none" as "none" | "before" | "after",
  calls: 0,
  failOnCall: 0,
}));
const FAILURE_BEFORE = "audit log unavailable";
const FAILURE_AFTER = "failure after the audit write";

vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...actual,
    recordAudit: vi.fn(
      async (...args: Parameters<typeof actual.recordAudit>) => {
        audit.calls++;
        if (audit.failure === "before") throw new Error(FAILURE_BEFORE);
        await actual.recordAudit(...args);
        if (audit.failure === "after" && audit.calls === audit.failOnCall) {
          throw new Error(FAILURE_AFTER);
        }
      },
    ),
  };
});

function failAudit(failure: "none" | "before" | "after", failOnCall = 0) {
  audit.failure = failure;
  audit.calls = 0;
  audit.failOnCall = failOnCall;
}

const MONDAY = "2026-11-02";
const MONDAY_DATE = new Date(`${MONDAY}T00:00:00.000Z`);

/** A Schulbegleiter assigned to a child on Mondays, signed in. */
async function signedInSchoolAssistant() {
  const { user, profile } = await createSchoolAssistant();
  const child = await createChild();
  await assign(child.id, profile.id, 0);
  actAs(user);
  return { sb: user, profile, child };
}

async function signedInAdmin() {
  const admin = await createUser(Role.ADMIN);
  actAs(admin);
  return admin;
}

async function pendingRequest(
  substituteUserId: string,
  kind: PendingRequestKind = PendingRequestKind.VERTRETUNG,
) {
  return prisma.pendingVertretungRequest.create({
    data: {
      kind,
      substituteUserId,
      childNameText: "Freitext Name",
      date: MONDAY_DATE,
      startTime: "08:00",
      endTime: "12:00",
      signatureKey: "signatures/vertretung-requests/pending.png",
      note: kind === PendingRequestKind.INDIRECT ? "Elterngespräch" : null,
    },
  });
}

async function openInvitation(email: string) {
  return prisma.invitation.create({
    data: {
      email,
      role: Role.ADMIN,
      token: `token-${email}`,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  });
}

/**
 * One change per case. `arrange` builds the data and signs in the acting
 * user; the function it returns makes the change.
 */
type Change = {
  name: string;
  arrange: () => Promise<() => Promise<ActionResult<unknown>>>;
  /**
   * How many of the change's audit writes belong to its transaction, when
   * fewer than all: a later record that is written on purpose after the commit
   * (storage clean-up) is not part of it.
   */
  recordsInTransaction?: number;
};

const changes: Change[] = [
  // Entries by an admin (child's history)
  {
    name: "admin creates an entry",
    arrange: async () => {
      const { profile } = await createSchoolAssistant();
      const child = await createChild();
      await signedInAdmin();
      return () =>
        createWorkEventAsAdminAction({
          childId: child.id,
          profileId: profile.id,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        });
    },
  },
  {
    name: "admin corrects a signed entry",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const entry = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
        signatureKey: "sig.png",
      });
      await signedInAdmin();
      const version = await shownVersion(entry.id);
      return () =>
        updateWorkEventAsAdminAction(entry.id, { version, endTime: "13:00" });
    },
  },
  {
    name: "admin edits an unsigned entry",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const entry = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
      });
      await signedInAdmin();
      const version = await shownVersion(entry.id);
      return () =>
        updateWorkEventAsAdminAction(entry.id, { version, endTime: "13:00" });
    },
  },
  // A Schulbegleiter's own sick day, by an admin (decided 2026-12-21)
  {
    name: "admin enters a Schulbegleiter's sick day",
    arrange: async () => {
      const { profile } = await createSchoolAssistant();
      await signedInAdmin();
      return () =>
        createSickDayAsAdminAction({ profileId: profile.id, date: MONDAY });
    },
  },
  {
    name: "admin corrects a signed sick day",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const sickDay = await createEntry({
        userId: sb.id,
        type: "SICK",
        startTime: null,
        endTime: null,
        signatureKey: "sig.png",
      });
      await signedInAdmin();
      const version = await shownVersion(sickDay.id);
      return () =>
        updateSickDayAsAdminAction(sickDay.id, {
          version,
          date: "2026-11-03",
        });
    },
  },
  {
    name: "admin deletes an entry",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const entry = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
      });
      await signedInAdmin();
      return () => deleteWorkEventAsAdminAction(entry.id);
    },
  },
  {
    name: "admin restores a corrected entry's original",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const original = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
        signatureKey: "sig.png",
      });
      await signedInAdmin();
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "13:00",
        }),
      );
      return () => restoreWorkEventAsAdminAction(original.id);
    },
  },
  {
    name: "admin takes back a correction not confirmed yet",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const original = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
        signatureKey: "sig.png",
      });
      await signedInAdmin();
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "13:00",
        }),
      );
      const correction = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: original.id },
      });
      return () => takeBackCorrectionAsAdminAction(correction.id);
    },
  },
  // Entries by the Schulbegleiter
  {
    name: "Schulbegleiter records work for two children",
    arrange: async () => {
      const { profile, child } = await signedInSchoolAssistant();
      const second = await createChild();
      await assign(second.id, profile.id, 0);
      return () =>
        createEventAction({
          type: "WORK",
          date: MONDAY,
          childIds: [child.id, second.id],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter reports a sick day",
    arrange: async () => {
      await signedInSchoolAssistant();
      return () =>
        createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter records indirect work for a known child",
    arrange: async () => {
      const { child } = await signedInSchoolAssistant();
      return () =>
        createIndirectEventByNameAction({
          childNameText: `${child.firstName} ${child.lastName}`,
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: "Elterngespräch",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter records pool work",
    arrange: async () => {
      const { profile } = await signedInSchoolAssistant();
      const pool = await prisma.pool.create({
        data: {
          name: "Pool Nord",
          school: { create: { name: "Schule" } },
          kostentraeger: { create: { name: "Kostenträger" } },
        },
      });
      await prisma.schoolAssistantProfile.update({
        where: { id: profile.id },
        data: { poolId: pool.id },
      });
      return () =>
        createPoolWorkEventAction({
          date: MONDAY,
          startTime: "08:00",
          endTime: "11:00",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter withdraws an entry",
    arrange: async () => {
      const { sb, child } = await signedInSchoolAssistant();
      const entry = await createEntry({
        userId: sb.id,
        childId: child.id,
        signatureKey: "sig.png",
      });
      return () => deleteEventAction(entry.id);
    },
  },
  {
    name: "Schulbegleiter confirms an admin's entries",
    arrange: async () => {
      const { sb, child } = await signedInSchoolAssistant();
      const ids: string[] = [];
      for (const startTime of ["08:00", "13:00"]) {
        ids.push(
          (
            await createEntry({
              userId: sb.id,
              childId: child.id,
              startTime,
              endTime: startTime === "08:00" ? "12:00" : "14:00",
            })
          ).id,
        );
      }
      const entries = await shownEntries(ids);
      return () =>
        confirmWorkEventsAction({ entries, signaturePngBase64: SIGNATURE });
    },
  },
  {
    name: "Schulbegleiter hands over a month",
    arrange: async () => {
      const { sb } = await signedInSchoolAssistant();
      const november = await asShown(sb.id, {
        year: 2026,
        month: 11,
        supervisorName: "Frau Lehrerin",
        signaturePngBase64: SIGNATURE,
      });
      return () => submitMonthlyReportAction(november);
    },
  },
  // Vertretung and indirect-service requests
  {
    name: "Schulbegleiter submits a Vertretung for an unknown child",
    arrange: async () => {
      await signedInSchoolAssistant();
      return () =>
        createVertretungRequestAction({
          childNameText: "Unbekanntes Kind",
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter submits a Vertretung for an exactly matched child",
    arrange: async () => {
      await signedInSchoolAssistant();
      const other = await createChild({ firstName: "Lina" });
      return () =>
        createVertretungRequestAction({
          childNameText: `${other.firstName} ${other.lastName}`,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter submits work for a Vertretung the admin set up",
    arrange: async () => {
      const { profile } = await signedInSchoolAssistant();
      const other = await createChild({ firstName: "Lina" });
      await prisma.childVertretung.create({
        data: {
          childId: other.id,
          substituteProfileId: profile.id,
          date: MONDAY_DATE,
          startTime: "08:00",
          endTime: "12:00",
        },
      });
      return () =>
        createVertretungRequestAction({
          childNameText: `${other.firstName} ${other.lastName}`,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "Schulbegleiter withdraws an open request",
    arrange: async () => {
      const { sb } = await signedInSchoolAssistant();
      const request = await pendingRequest(sb.id);
      return () => deleteOwnVertretungRequestAction(request.id);
    },
  },
  {
    name: "Schulbegleiter undoes an own Vertretung",
    arrange: async () => {
      await signedInSchoolAssistant();
      const other = await createChild({ firstName: "Lina" });
      ok(
        await createVertretungRequestAction({
          childNameText: `${other.firstName} ${other.lastName}`,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      );
      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      return () => deleteOwnVertretungAction(request.id);
    },
  },
  {
    name: "Schulbegleiter queues indirect work for an unknown child",
    arrange: async () => {
      await signedInSchoolAssistant();
      return () =>
        createIndirectEventByNameAction({
          childNameText: "Niemand Bekanntes",
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: "Elterngespräch",
          signaturePngBase64: SIGNATURE,
        });
    },
  },
  {
    name: "admin resolves a Vertretung request",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const child = await createChild();
      const request = await pendingRequest(sb.id);
      await signedInAdmin();
      return () =>
        resolveVertretungRequestAction(request.id, { childId: child.id });
    },
  },
  {
    name: "admin rejects a Vertretung request",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const request = await pendingRequest(sb.id);
      await signedInAdmin();
      return () => rejectVertretungRequestAction(request.id);
    },
  },
  {
    name: "admin resolves an indirect-service request",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const child = await createChild();
      const request = await pendingRequest(sb.id, PendingRequestKind.INDIRECT);
      await signedInAdmin();
      return () =>
        resolveIndirectRequestAction(request.id, { childId: child.id });
    },
  },
  {
    name: "admin rejects an indirect-service request",
    arrange: async () => {
      const { user: sb } = await createSchoolAssistant();
      const request = await pendingRequest(sb.id, PendingRequestKind.INDIRECT);
      await signedInAdmin();
      return () => rejectIndirectRequestAction(request.id);
    },
  },
  // Users and invitations
  {
    name: "admin invites an admin",
    arrange: async () => {
      await signedInAdmin();
      return () =>
        inviteAdminUserAction({
          name: "Neue Person",
          email: "neue.person@example.test",
          role: Role.ADMIN,
        });
    },
  },
  {
    name: "admin resends an invitation",
    arrange: async () => {
      const invitation = await openInvitation("neu.admin@example.test");
      await signedInAdmin();
      return () => resendAdminInvitationAction(invitation.id);
    },
  },
  {
    name: "admin withdraws an invitation",
    arrange: async () => {
      const invitation = await openInvitation("neu.admin@example.test");
      await signedInAdmin();
      return () => cancelAdminInvitationAction(invitation.id);
    },
  },
  {
    name: "Hauptadmin promotes an admin",
    arrange: async () => {
      const admin = await createUser(Role.ADMIN);
      actAs(await createUser(Role.OWNER));
      return () => promoteUserToOwnerAction(admin.id);
    },
  },
  {
    name: "Hauptadmin removes an admin",
    arrange: async () => {
      const admin = await createUser(Role.ADMIN);
      actAs(await createUser(Role.OWNER));
      return () => removeAdminUserAction(admin.id);
    },
  },
  {
    name: "Hauptadmin resets an admin's two-factor login",
    arrange: async () => {
      const admin = await createUser(Role.ADMIN);
      await prisma.twoFactor.create({
        data: {
          id: `tf-${admin.id}`,
          userId: admin.id,
          secret: "secret",
          backupCodes: "codes",
        },
      });
      actAs(await createUser(Role.OWNER));
      return () => resetUserTwoFactorAction(admin.id);
    },
  },
  {
    name: "Hauptadmin unlocks an admin's two-factor login",
    arrange: async () => {
      const admin = await createUser(Role.ADMIN);
      await prisma.twoFactor.create({
        data: {
          id: `tf-${admin.id}`,
          userId: admin.id,
          secret: "secret",
          backupCodes: "codes",
          failedVerificationCount: 5,
          lockedUntil: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      actAs(await createUser(Role.OWNER));
      return () => unlockUserTwoFactorAction(admin.id);
    },
  },
  {
    name: "admin deletes a Schulbegleiter with their entries",
    arrange: async () => {
      const { user: sb, profile } = await createSchoolAssistant();
      await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
        signatureKey: "sig.png",
      });
      await signedInAdmin();
      return () =>
        deleteSchoolAssistantAction(profile.id, {
          confirmation: DELETION_CONFIRMATION_PHRASE,
        });
    },
    // SIGNATURE_FILES_DELETED follows after the commit, on purpose.
    recordsInTransaction: 1,
  },
  // Holiday plans (#424)
  {
    name: "admin creates a holiday plan with holidays",
    arrange: async () => {
      await signedInAdmin();
      return () =>
        createHolidayPlanAction({
          name: "Ferienplan West",
          entries: [{ startDate: "2027-07-01", endDate: "2027-08-11" }],
        });
    },
  },
  {
    name: "admin renames a holiday plan",
    arrange: async () => {
      const plan = await createHolidayPlan({ name: "Ferienplan Nord" });
      await signedInAdmin();
      return () => updateHolidayPlanAction(plan.id, { name: "Ferienplan Ost" });
    },
  },
  {
    name: "admin deletes a holiday plan with its holidays",
    arrange: async () => {
      const plan = await createHolidayPlan({
        holidays: [{ startDate: "2027-07-01", endDate: "2027-08-11" }],
      });
      await signedInAdmin();
      return () => deleteHolidayPlanAction(plan.id);
    },
  },
  {
    name: "admin adds a holiday",
    arrange: async () => {
      const plan = await createHolidayPlan();
      await signedInAdmin();
      return () =>
        addHolidayEntryAction({
          planId: plan.id,
          startDate: "2026-11-18",
          endDate: "2026-11-18",
        });
    },
  },
  {
    name: "admin changes a holiday",
    arrange: async () => {
      const plan = await createHolidayPlan({
        holidays: [{ startDate: "2026-10-19", endDate: "2026-10-30" }],
      });
      await signedInAdmin();
      return () =>
        updateHolidayEntryAction(plan.holidays[0].id, {
          startDate: "2026-10-12",
          endDate: "2026-10-30",
        });
    },
  },
  {
    name: "admin deletes a holiday",
    arrange: async () => {
      const plan = await createHolidayPlan({
        holidays: [{ startDate: "2026-10-19", endDate: "2026-10-30" }],
      });
      await signedInAdmin();
      return () => deleteHolidayEntryAction(plan.holidays[0].id);
    },
  },
  // A school's holiday plan (decided 2026-12-21)
  {
    name: "admin assigns a holiday plan to schools",
    arrange: async () => {
      const plan = await createHolidayPlan();
      const first = await createSchool();
      const second = await createSchool({
        holidayPlanId: (await createHolidayPlan()).id,
      });
      await signedInAdmin();
      return () =>
        assignHolidayPlanAction({
          schoolIds: [first.id, second.id],
          holidayPlanId: plan.id,
        });
    },
  },
  {
    name: "admin removes a school's holiday plan in its details",
    arrange: async () => {
      const school = await createSchool({
        holidayPlanId: (await createHolidayPlan()).id,
      });
      await signedInAdmin();
      return () => updateSchoolAction(school.id, { holidayPlanId: null });
    },
  },
  {
    name: "admin creates a school with a holiday plan",
    arrange: async () => {
      const plan = await createHolidayPlan();
      await signedInAdmin();
      return () =>
        createSchoolAction({ name: "Schule am Hang", holidayPlanId: plan.id });
    },
  },
  // A child's sick-day note (decided 2026-12-21)
  {
    name: "admin changes the note of a child's sick day",
    arrange: async () => {
      const absence = await createAbsence((await createChild()).id, {
        note: "Fieber",
      });
      await signedInAdmin();
      return () =>
        updateAbsenceNoteAction(absence.id, {
          version: absence.updatedAt.toISOString(),
          note: "Arzttermin",
        });
    },
  },
];

describeDb("audit log: same transaction as the change", () => {
  beforeEach(async () => {
    failAudit("none");
    await resetDatabase();
  });

  describe("fails closed when the record cannot be written", () => {
    it("creates no entry without its audit record", async () => {
      const { profile } = await createSchoolAssistant();
      const child = await createChild();
      await signedInAdmin();
      failAudit("before");

      await expect(
        createWorkEventAsAdminAction({
          childId: child.id,
          profileId: profile.id,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        }),
      ).rejects.toThrow(FAILURE_BEFORE);
      expect(await prisma.event.count()).toBe(0);
    });

    it("deletes no entry without its audit record", async () => {
      const { user: sb } = await createSchoolAssistant();
      const entry = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
      });
      await signedInAdmin();
      failAudit("before");

      await expect(deleteWorkEventAsAdminAction(entry.id)).rejects.toThrow(
        FAILURE_BEFORE,
      );
      const row = await prisma.event.findUniqueOrThrow({
        where: { id: entry.id },
      });
      expect(row.deleted).toBe(false);
    });

    it("changes no role without its audit record", async () => {
      const admin = await createUser(Role.ADMIN);
      actAs(await createUser(Role.OWNER));
      failAudit("before");

      await expect(promoteUserToOwnerAction(admin.id)).rejects.toThrow(
        FAILURE_BEFORE,
      );
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: admin.id },
      });
      expect(row.role).toBe(Role.ADMIN);
    });
  });

  describe("rolls the record back with the change", () => {
    it.each(changes)("$name", async ({ arrange, recordsInTransaction }) => {
      // A normal run: how many records does the change write?
      const change = await arrange();
      failAudit("none");
      ok(await change());
      const records = audit.calls;
      expect(records).toBeGreaterThan(0);
      expect(await prisma.auditLog.count()).toBeGreaterThanOrEqual(records);

      // The same change again, failing right after its last record in the
      // transaction was written: the database must be exactly as before.
      await resetDatabase();
      const again = await arrange();
      const before = await databaseSnapshot();
      failAudit("after", recordsInTransaction ?? records);

      await expect(again()).rejects.toThrow(FAILURE_AFTER);
      expect(await databaseSnapshot()).toEqual(before);
    });
  });
});
