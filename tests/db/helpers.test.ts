import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { INVITE_TOKEN_HEADER } from "@/lib/invite-token";
import { Role } from "@/generated/prisma";
import { getOnboardingStateUseCase } from "@/use-cases/get-onboarding-state";
import {
  assign,
  createAbsence,
  createChild,
  createCostBearer,
  createEntry,
  createHolidayPlan,
  createInvitation,
  createInvitedSchoolAssistant,
  createMonthlyReport,
  createPool,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  createWorkshop,
  dateOnly,
  describeDb,
  resetDatabase,
  signedEntry,
} from "./helpers";

// Smoke tests of the shared factories: each makes a valid row from its
// defaults and takes overrides, and resetDatabase() removes what they made.

const DAY = new Date("2026-11-02T00:00:00.000Z");

describe("dateOnly", () => {
  it("turns YYYY-MM-DD into UTC midnight and leaves a Date at UTC midnight alone", () => {
    expect(dateOnly("2026-11-02")).toEqual(DAY);
    expect(dateOnly("2028-02-29")).toEqual(
      new Date("2028-02-29T00:00:00.000Z"),
    );
    const date = new Date("2026-11-03T00:00:00.000Z");
    expect(dateOnly(date)).toBe(date);
  });

  it("refuses text that is not YYYY-MM-DD", () => {
    expect(() => dateOnly("2.11.2026")).toThrow("expected YYYY-MM-DD");
  });

  // Date would roll these over into the next month: 2026-02-29 is 1 March.
  it.each(["2026-02-29", "2026-04-31", "2026-11-00", "2026-13-01"])(
    "refuses %s, a day that does not exist",
    (value) => {
      expect(() => dateOnly(value)).toThrow(`there is no day "${value}"`);
    },
  );

  // The DATE column keeps only the UTC day: 00:30 in Berlin on 3 November is
  // 2 November in UTC.
  it.each([
    ["a time of day", new Date("2026-11-03T10:00:00.000Z")],
    ["00:30 in Berlin", new Date("2026-11-02T23:30:00.000Z")],
    ["an invalid Date", new Date(Number.NaN)],
  ])("refuses a Date with %s", (_, value) => {
    expect(() => dateOnly(value)).toThrow("expected a Date at UTC midnight");
  });
});

describeDb("test factories", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("entries", () => {
    it("createEntry takes the day as YYYY-MM-DD and stays unsigned", async () => {
      const { user } = await createSchoolAssistant();

      const entry = await createEntry({ userId: user.id, date: "2026-11-05" });

      expect(entry).toMatchObject({
        type: "WORK",
        date: new Date("2026-11-05T00:00:00.000Z"),
        startTime: "08:00",
        endTime: "12:00",
        signatureKey: null,
        deleted: false,
      });
    });

    it("signedEntry signs with a key the way the app names it", async () => {
      const { user } = await createSchoolAssistant();
      const child = await createChild();

      const entry = await signedEntry({ userId: user.id, childId: child.id });

      expect(entry).toMatchObject({ childId: child.id, date: DAY });
      expect(entry.signatureKey).toMatch(
        new RegExp(`^signatures/events/${user.id}/[0-9a-f-]{36}\\.png$`),
      );
      const own = await signedEntry({
        userId: user.id,
        signatureKey: "own.png",
        type: "SICK",
        startTime: null,
        endTime: null,
      });
      expect(own).toMatchObject({
        signatureKey: "own.png",
        type: "SICK",
        startTime: null,
      });
    });

    it("signedEntry signs pool work, and refuses work or an indirect service for nobody", async () => {
      const { user } = await createSchoolAssistant();
      const pool = await createPool();

      expect(
        await signedEntry({ userId: user.id, poolId: pool.id }),
      ).toMatchObject({ type: "WORK", poolId: pool.id, childId: null });
      await expect(signedEntry({ userId: user.id })).rejects.toThrow(
        "the app signs no WORK entry without a childId or a poolId",
      );
      await expect(
        signedEntry({ userId: user.id, type: "INDIRECT", poolId: pool.id }),
      ).rejects.toThrow("the app signs no INDIRECT entry without a childId");
      expect(await prisma.event.count()).toBe(1);
    });

    it("createEntry refuses a day that does not exist instead of moving it", async () => {
      const { user } = await createSchoolAssistant();

      await expect(
        createEntry({ userId: user.id, date: "2026-02-29" }),
      ).rejects.toThrow('there is no day "2026-02-29"');
      expect(await prisma.event.count()).toBe(0);
    });
  });

  describe("createMonthlyReport", () => {
    it("hands over November 2026 by default", async () => {
      const { user } = await createSchoolAssistant();

      const report = await createMonthlyReport(user.id);

      expect(report).toMatchObject({
        userId: user.id,
        year: 2026,
        month: 11,
        supervisorName: "Lehrkraft",
        supervisorSignatureKey: `signatures/monthly/${user.id}/2026-11.png`,
      });
    });

    it("takes another month, and refuses a second report for the same month", async () => {
      const { user } = await createSchoolAssistant();

      const report = await createMonthlyReport(user.id, {
        year: 2027,
        month: 1,
        supervisorName: "Frau Lehrerin",
      });

      expect(report).toMatchObject({
        year: 2027,
        month: 1,
        supervisorName: "Frau Lehrerin",
        supervisorSignatureKey: `signatures/monthly/${user.id}/2027-01.png`,
      });
      await expect(
        createMonthlyReport(user.id, { year: 2027, month: 1 }),
      ).rejects.toThrow(/Unique constraint/);
    });
  });

  describe("schools, cost bearers, pools", () => {
    it("createSchool and createCostBearer make named rows, overrides win", async () => {
      const plan = await createHolidayPlan();

      const school = await createSchool();
      const placed = await createSchool({
        name: "Grundschule Am Bach",
        holidayPlanId: plan.id,
        lat: 48.1371,
        lng: 11.5754,
      });
      const bearer = await createCostBearer();
      const named = await createCostBearer({
        name: "Bezirk",
        email: "kt@example.test",
      });

      expect(school).toMatchObject({
        name: expect.stringMatching(/^Schule /),
        holidayPlanId: null,
        lat: null,
      });
      expect(placed).toMatchObject({
        name: "Grundschule Am Bach",
        holidayPlanId: plan.id,
      });
      expect(Number(placed.lat)).toBe(48.1371);
      expect(Number(placed.lng)).toBe(11.5754);
      expect(bearer.name).toMatch(/^Kostenträger /);
      expect(named).toMatchObject({ name: "Bezirk", email: "kt@example.test" });
    });

    it("createPool makes its own school and cost bearer by default", async () => {
      const pool = await createPool();

      expect(pool.name).toMatch(/^Pool /);
      expect(await prisma.school.count()).toBe(1);
      expect(await prisma.kostentraeger.count()).toBe(1);
      expect(
        await prisma.pool.findUniqueOrThrow({
          where: { id: pool.id },
          include: { school: true, kostentraeger: true },
        }),
      ).toMatchObject({
        school: { id: pool.schoolId },
        kostentraeger: { id: pool.kostentraegerId },
      });
    });

    it("createPool takes a school, a cost bearer, children and Schulbegleiter", async () => {
      const school = await createSchool();
      const bearer = await createCostBearer();
      const child = await createChild();
      const { profile } = await createSchoolAssistant();

      const pool = await createPool({
        name: "Pool Ost",
        schoolId: school.id,
        kostentraegerId: bearer.id,
        childIds: [child.id],
        profileIds: [profile.id],
      });

      expect(pool).toMatchObject({
        name: "Pool Ost",
        schoolId: school.id,
        kostentraegerId: bearer.id,
      });
      expect(
        await prisma.child.findUniqueOrThrow({ where: { id: child.id } }),
      ).toMatchObject({ poolId: pool.id });
      expect(
        await prisma.schoolAssistantProfile.findUniqueOrThrow({
          where: { id: profile.id },
        }),
      ).toMatchObject({ poolId: pool.id });
    });

    it("createPool refuses an id that does not exist, e.g. a user id for a profile id", async () => {
      const { user } = await createSchoolAssistant();

      await expect(createPool({ profileIds: [user.id] })).rejects.toThrow(
        "a child or profile id does not exist",
      );
    });
  });

  describe("createHolidayPlan", () => {
    it("makes an empty plan by default", async () => {
      const plan = await createHolidayPlan();

      expect(plan.name).toMatch(/^Ferienplan /);
      expect(plan.holidays).toEqual([]);
    });

    it("makes the holidays, returned by start date", async () => {
      const plan = await createHolidayPlan({
        name: "Bayern 2026/27",
        holidays: [
          {
            name: "Weihnachten",
            startDate: "2026-12-24",
            endDate: "2027-01-08",
          },
          { startDate: "2026-11-02", endDate: "2026-11-06" },
        ],
      });

      expect(plan.name).toBe("Bayern 2026/27");
      expect(plan.holidays).toEqual([
        expect.objectContaining({
          planId: plan.id,
          name: null,
          startDate: DAY,
          endDate: new Date("2026-11-06T00:00:00.000Z"),
        }),
        expect.objectContaining({
          name: "Weihnachten",
          startDate: new Date("2026-12-24T00:00:00.000Z"),
          endDate: new Date("2027-01-08T00:00:00.000Z"),
        }),
      ]);
    });
  });

  describe("createWorkshop", () => {
    it("makes a named workshop, overrides win", async () => {
      expect(await createWorkshop()).toMatchObject({
        name: expect.stringMatching(/^Workshop /),
        description: null,
      });
      expect(
        await createWorkshop({ name: "Erste Hilfe", description: "Kurs" }),
      ).toMatchObject({ name: "Erste Hilfe", description: "Kurs" });
    });
  });

  describe("assign", () => {
    it("assigns on Monday from 08:00 to 12:00 by default, overrides win", async () => {
      const child = await createChild();
      const { profile } = await createSchoolAssistant();

      expect(await assign(child.id, profile.id)).toMatchObject({
        childId: child.id,
        profileId: profile.id,
        weekday: 0,
        startTime: "08:00",
        endTime: "12:00",
        tandem: false,
      });
      expect(
        await assign(child.id, profile.id, 3, {
          startTime: "07:45",
          endTime: "13:15",
          tandem: true,
        }),
      ).toMatchObject({
        weekday: 3,
        startTime: "07:45",
        endTime: "13:15",
        tandem: true,
      });
    });
  });

  describe("a child's schedule, sick days and Vertretungen", () => {
    it("createSchedule makes a Monday block from 08:00 to 12:00", async () => {
      const child = await createChild();

      expect(await createSchedule(child.id)).toMatchObject({
        childId: child.id,
        weekday: 0,
        startTime: "08:00",
        endTime: "12:00",
      });
      expect(
        await createSchedule(child.id, {
          weekday: 4,
          startTime: "07:45",
          endTime: "13:15",
        }),
      ).toMatchObject({ weekday: 4, startTime: "07:45", endTime: "13:15" });
    });

    it("createAbsence makes an admin's sick day, or a Schulbegleiter's report", async () => {
      const child = await createChild();
      const { user } = await createSchoolAssistant();

      expect(await createAbsence(child.id)).toMatchObject({
        childId: child.id,
        date: DAY,
        note: null,
        createdByUserId: null,
      });
      expect(
        await createAbsence(child.id, {
          date: "2026-11-03",
          note: "Fieber",
          createdByUserId: user.id,
          createdAt: new Date("2026-11-03T06:00:00.000Z"),
        }),
      ).toMatchObject({
        date: new Date("2026-11-03T00:00:00.000Z"),
        note: "Fieber",
        createdByUserId: user.id,
        createdAt: new Date("2026-11-03T06:00:00.000Z"),
      });
    });

    it("createAbsence refuses a second sick day for the same child and day", async () => {
      const child = await createChild();
      await createAbsence(child.id);

      await expect(createAbsence(child.id)).rejects.toThrow(
        /Unique constraint/,
      );
    });

    it("createVertretung plans a substitute for one day", async () => {
      const child = await createChild();
      const { profile } = await createSchoolAssistant();

      expect(await createVertretung(child.id, profile.id)).toMatchObject({
        childId: child.id,
        substituteProfileId: profile.id,
        date: DAY,
        startTime: "08:00",
        endTime: "12:00",
      });
      expect(
        await createVertretung(child.id, profile.id, {
          date: "2026-11-04",
          startTime: "10:00",
          endTime: "11:30",
        }),
      ).toMatchObject({
        date: new Date("2026-11-04T00:00:00.000Z"),
        startTime: "10:00",
        endTime: "11:30",
      });
    });
  });

  describe("createInvitation", () => {
    it("makes an open invitation for the role it is given, valid for 7 days", async () => {
      const before = Date.now();

      const invitation = await createInvitation({ role: Role.ADMIN });

      expect(invitation).toMatchObject({
        email: expect.stringMatching(/@example\.test$/),
        role: "ADMIN",
        isUsed: false,
        token: expect.stringMatching(/^[0-9a-f]{128}$/),
      });
      const sevenDays = 7 * 24 * 60 * 60 * 1000;
      // MySQL keeps milliseconds (DATETIME(3)).
      expect(invitation.expiresAt.getTime()).toBeGreaterThanOrEqual(
        before + sevenDays,
      );
      expect(invitation.expiresAt.getTime()).toBeLessThanOrEqual(
        Date.now() + sevenDays,
      );
      expect(await getOnboardingStateUseCase(invitation.token)).toEqual({
        valid: true,
        email: invitation.email,
        role: Role.ADMIN,
        name: null,
      });
    });

    it("takes an email, a used or revoked state", async () => {
      const invitation = await createInvitation({
        email: "neu@example.test",
        role: Role.OWNER,
        expiresAt: new Date(0),
        isUsed: true,
      });

      expect(invitation).toMatchObject({
        email: "neu@example.test",
        role: "OWNER",
        expiresAt: new Date(0),
        isUsed: true,
      });
    });

    it("refuses to guess the role, and points to createInvitedSchoolAssistant", async () => {
      await expect(
        // @ts-expect-error The role is required.
        createInvitation({ email: "neu@example.test" }),
      ).rejects.toThrow(
        /createInvitation: pass the role\. .*use createInvitedSchoolAssistant\(\)/,
      );
      expect(await prisma.invitation.count()).toBe(0);
    });

    it("makes a Schulbegleiter invitation without a profile, which the app treats as withdrawn", async () => {
      const invitation = await createInvitation({
        role: Role.SCHOOL_ASSISTANT,
      });

      expect(await prisma.schoolAssistantProfile.count()).toBe(0);
      expect(await getOnboardingStateUseCase(invitation.token)).toEqual({
        valid: false,
        reason: "revoked",
      });
    });
  });

  describe("createInvitedSchoolAssistant", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("makes the pending profile and its open invitation, as an admin does", async () => {
      const { profile, invitation } = await createInvitedSchoolAssistant();

      expect(profile).toMatchObject({
        email: expect.stringMatching(/@example\.test$/),
        name: expect.stringMatching(/^Schulbegleiter /),
        status: "INVITATION_PENDING",
        userId: null,
      });
      expect(invitation).toMatchObject({
        email: profile.email,
        role: "SCHOOL_ASSISTANT",
        isUsed: false,
      });
      expect(await getOnboardingStateUseCase(invitation.token)).toEqual({
        valid: true,
        email: profile.email,
        role: Role.SCHOOL_ASSISTANT,
        name: profile.name,
      });
    });

    it("takes profile columns, and invitation columns in `invitation`", async () => {
      const pool = await createPool();

      const { profile, invitation } = await createInvitedSchoolAssistant({
        email: "sam@example.test",
        name: "Sam Beispiel",
        poolId: pool.id,
        invitation: { expiresAt: new Date(0) },
      });

      expect(profile).toMatchObject({
        email: "sam@example.test",
        name: "Sam Beispiel",
        poolId: pool.id,
        status: "INVITATION_PENDING",
      });
      expect(invitation).toMatchObject({
        email: "sam@example.test",
        expiresAt: new Date(0),
      });
    });

    it("is linked to the account when the Schulbegleiter signs up with the link", async () => {
      const { profile, invitation } = await createInvitedSchoolAssistant({
        name: "Sam Beispiel",
      });
      // Better Auth's leaked-password check (haveIBeenPwned) calls out.
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));

      const { user } = await auth.api.signUpEmail({
        body: {
          email: profile.email,
          password: "ein-sehr-langes-passwort",
          name: "Sam Beispiel",
        },
        headers: new Headers({ [INVITE_TOKEN_HEADER]: invitation.token }),
      });

      expect(
        await prisma.schoolAssistantProfile.findUniqueOrThrow({
          where: { id: profile.id },
        }),
      ).toMatchObject({ userId: user.id, status: "ACCEPTED" });
    });
  });

  it("resetDatabase removes every row the factories made", async () => {
    const admin = await createUser(Role.ADMIN);
    const { user, profile } = await createSchoolAssistant();
    const child = await createChild();
    await assign(child.id, profile.id);
    const plan = await createHolidayPlan({
      holidays: [{ startDate: "2026-12-24", endDate: "2027-01-08" }],
    });
    const school = await createSchool({ holidayPlanId: plan.id });
    const pool = await createPool({
      schoolId: school.id,
      childIds: [child.id],
      profileIds: [profile.id],
    });
    await createEntry({ userId: user.id, childId: child.id });
    await signedEntry({ userId: user.id, poolId: pool.id });
    await createMonthlyReport(user.id);
    await createWorkshop();
    await createSchedule(child.id);
    await createAbsence(child.id, { createdByUserId: user.id });
    await createVertretung(child.id, profile.id);
    await createInvitation({ role: Role.ADMIN, email: admin.email });
    await createInvitedSchoolAssistant();

    await resetDatabase();

    expect({
      user: await prisma.user.count(),
      schoolAssistantProfile: await prisma.schoolAssistantProfile.count(),
      child: await prisma.child.count(),
      childAssignment: await prisma.childAssignment.count(),
      holidayPlan: await prisma.holidayPlan.count(),
      holidayPlanEntry: await prisma.holidayPlanEntry.count(),
      school: await prisma.school.count(),
      kostentraeger: await prisma.kostentraeger.count(),
      pool: await prisma.pool.count(),
      event: await prisma.event.count(),
      monthlyReport: await prisma.monthlyReport.count(),
      workshop: await prisma.workshop.count(),
      schedule: await prisma.schedule.count(),
      childAbsence: await prisma.childAbsence.count(),
      childVertretung: await prisma.childVertretung.count(),
      invitation: await prisma.invitation.count(),
    }).toEqual({
      user: 0,
      schoolAssistantProfile: 0,
      child: 0,
      childAssignment: 0,
      holidayPlan: 0,
      holidayPlanEntry: 0,
      school: 0,
      kostentraeger: 0,
      pool: 0,
      event: 0,
      monthlyReport: 0,
      workshop: 0,
      schedule: 0,
      childAbsence: 0,
      childVertretung: 0,
      invitation: 0,
    });
  });
});
