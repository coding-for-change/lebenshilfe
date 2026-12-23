import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  PendingRequestKind,
  PendingVertretungStatus,
  Role,
  type Prisma,
} from "@/generated/prisma";
import LandingPage from "@/app/page";
import type { SchoolAssistantApp } from "@/features/timesheet/components/timesheet-shell";
import {
  createVertretungRequestAction,
  deleteOwnVertretungRequestAction,
  markRequestsCheckedAction,
  reassignMatchedRequestAction,
  rejectIndirectRequestAction,
  rejectMatchedRequestAction,
  rejectVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import { deleteWorkEventAsAdminAction } from "@/features/children/actions";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import {
  createIndirectEventByNameAction,
  deleteEventAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  asShown,
  assign,
  auditRecords,
  createChild,
  createCostBearer,
  createEntry,
  createHolidayPlan,
  createPool,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  whileHeld,
} from "./helpers";

// A name a Schulbegleiter types for a Vertretung or for indirect service
// looks the same to them whether it is the name of a child or not (decided
// 2026-12-18, refined 2026-12-23). A name that matches exactly one child is
// still matched on submission and billed as before, but the Schulbegleiter
// gets the same answer and sees the same start page as for a name that
// matches no child, until an admin has dealt with it in Handlungsbedarf:
// confirmed the match, chosen another child or declined it, as an admin
// assigns or declines an open request. Every name is made up.

// The page hands its data to client components; only the props matter here
// (as in child-view-home.test.ts).
vi.mock("@/features/timesheet/components/timesheet-shell", () => ({
  SchoolAssistantApp: () => null,
}));
vi.mock("@/features/children/components/children-table", () => ({
  ChildrenTable: () => null,
}));
vi.mock(
  "@/features/school-assistants/components/school-assistants-table",
  () => ({ SchoolAssistantsTable: () => null }),
);

type View = ComponentProps<typeof SchoolAssistantApp>;

const MONDAY = "2026-11-02";
const NOTE = "Hilfeplan vorbereitet";
/** The name of the child in the database. */
const MATCHING = "Lina Beispielkind";
/** A name no child has. */
const UNKNOWN = "Mila Musterkind";

const QUEUED = { ok: true, data: { status: "QUEUED" } };
const ONE_OPEN =
  "Für diesen Monat ist noch 1 Antrag offen, den die Verwaltung zuordnen muss. Bitte warten Sie, bis er zugeordnet ist.";
const MATCH_GONE = {
  ok: false,
  error:
    "Diese Zuordnung wurde bereits bestätigt, geändert oder zurückgezogen. Bitte laden Sie die Seite neu.",
};
const ALREADY_CHECKED = {
  ok: false,
  error:
    "Diese Zuordnungen wurden bereits bestätigt, geändert oder zurückgezogen. Bitte laden Sie die Seite neu.",
};
const november = {
  year: 2026,
  month: 11,
  supervisorName: "Lehrkraft",
  signaturePngBase64: SIGNATURE,
};

function vertretung(
  childNameText: string,
  startTime = "08:00",
  endTime = "12:00",
) {
  return {
    childNameText,
    date: MONDAY,
    startTime,
    endTime,
    signaturePngBase64: SIGNATURE,
  };
}

function indirect(childNameText: string) {
  return {
    childNameText,
    date: MONDAY,
    startTime: "13:00",
    endTime: "14:00",
    note: NOTE,
    signaturePngBase64: SIGNATURE,
  };
}

/** Values that differ between any two records, whoever they belong to. */
const PER_RECORD = new Set(["createdAt", "updatedAt", "signatureKey"]);

/**
 * What the Schulbegleiter's start page hands to the browser, with the
 * Schulbegleiter, their requests, entries and Vertretungen, and the name they typed
 * replaced, and the values that differ between any two records (PER_RECORD)
 * left out, so the pages of two Schulbegleiter can be compared.
 */
async function startPage(user: TestUser, typedName: string) {
  const [requests, entries, vertretungen] = await Promise.all([
    prisma.pendingVertretungRequest.findMany({
      where: { substituteUserId: user.id },
      select: { id: true },
    }),
    prisma.event.findMany({ where: { userId: user.id }, select: { id: true } }),
    prisma.vertretung.findMany({
      where: { substituteProfile: { userId: user.id } },
      select: { id: true },
    }),
  ]);
  actAs(user);
  const { currentUser, ...view } = (await LandingPage()).props as View;
  expect(currentUser.id).toBe(user.id);
  let text = JSON.stringify(view);
  for (const [from, to] of [
    [user.id, "<sb>"],
    ...requests.map((r) => [r.id, "<request>"]),
    ...entries.map((e) => [e.id, "<entry>"]),
    ...vertretungen.map((v) => [v.id, "<vertretung>"]),
    [typedName, "<typed>"],
  ]) {
    text = text.split(from).join(to);
  }
  return JSON.parse(text, (key, value) =>
    PER_RECORD.has(key) && value !== null ? "<per record>" : value,
  ) as Record<string, unknown>;
}

describeDb(
  "a typed name looks the same to the Schulbegleiter whether it matches or not",
  () => {
    let admin: TestUser;
    let sb: TestUser;
    let sbProfileId: string;
    let other: TestUser;
    let child: Awaited<ReturnType<typeof createChild>>;

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // November is over, so it can be handed over.
      vi.setSystemTime(new Date("2026-12-14T10:00:00.000Z"));
      await resetDatabase();
      vi.clearAllMocks();
      admin = await createUser(Role.ADMIN);
      const assistant = await createSchoolAssistant();
      sb = assistant.user;
      sbProfileId = assistant.profile.id;
      other = (await createSchoolAssistant()).user;
      child = await createChild({
        firstName: "Lina",
        lastName: "Beispielkind",
      });
      // The child's Stundenplan on Mondays: a match must not show it.
      await createSchedule(child.id, { startTime: "08:00", endTime: "12:00" });
    });

    afterEach(() => {
      vi.useRealTimers();
      actAs(null);
    });

    async function requestOf(user: TestUser) {
      return prisma.pendingVertretungRequest.findFirstOrThrow({
        where: { substituteUserId: user.id },
        orderBy: { createdAt: "asc" },
      });
    }

    describe("before an admin has acted", () => {
      it("answers a Vertretung by a child's name exactly as one by a name no child has", async () => {
        actAs(sb);
        const matching = await createVertretungRequestAction(
          vertretung(MATCHING),
        );
        actAs(other);
        const unknown = await createVertretungRequestAction(
          vertretung(UNKNOWN),
        );

        expect(matching).toEqual(QUEUED);
        expect(unknown).toEqual(QUEUED);
      });

      it("answers indirect service by a child's name exactly as by a name no child has", async () => {
        actAs(sb);
        const matching = await createIndirectEventByNameAction(
          indirect(MATCHING),
        );
        actAs(other);
        const unknown = await createIndirectEventByNameAction(
          indirect(UNKNOWN),
        );

        expect(matching).toEqual(QUEUED);
        expect(unknown).toEqual(QUEUED);
      });

      it("shows the same start page for a Vertretung and indirect service by either name", async () => {
        for (const [user, name] of [
          [sb, MATCHING],
          [other, UNKNOWN],
        ] as const) {
          actAs(user);
          ok(await createVertretungRequestAction(vertretung(name)));
          ok(await createIndirectEventByNameAction(indirect(name)));
        }

        const matching = await startPage(sb, MATCHING);
        const unknown = await startPage(other, UNKNOWN);

        expect(matching).toEqual(unknown);
        // Both see what they typed, waiting for the admin, and nothing else:
        // no entry, no child, no Vertretung.
        expect(matching).toMatchObject({
          events: [],
          assignedChildren: [],
          substituteOn: [],
          childAbsences: [],
          childSchoolHolidays: [],
          pendingVertretungRequests: [
            {
              id: "<request>",
              date: MONDAY,
              childNameText: "<typed>",
              startTime: "08:00",
              endTime: "12:00",
              status: "PENDING",
            },
          ],
          pendingIndirectRequests: [
            {
              id: "<request>",
              date: MONDAY,
              childNameText: "<typed>",
              startTime: "13:00",
              endTime: "14:00",
              note: NOTE,
            },
          ],
        });
        // The match was written all the same: the entries are there.
        expect(
          await prisma.event.findMany({
            where: { userId: sb.id },
            select: { type: true, childId: true },
            orderBy: { startTime: "asc" },
          }),
        ).toEqual([
          { type: "WORK", childId: child.id },
          { type: "INDIRECT", childId: child.id },
        ]);
        expect(await prisma.event.count({ where: { userId: other.id } })).toBe(
          0,
        );
      });

      it("lists a Schulbegleiter's requests of one day in the order they were sent, whichever name comes first", async () => {
        const sent = [
          [sb, [MATCHING, UNKNOWN]],
          [other, [UNKNOWN, MATCHING]],
        ] as const;
        for (const [user, names] of sent) {
          actAs(user);
          for (const name of names) {
            ok(await createVertretungRequestAction(vertretung(name)));
            ok(await createIndirectEventByNameAction(indirect(name)));
            // The next one, at the same times, is sent a millisecond later.
            vi.setSystemTime(Date.now() + 1);
          }
        }

        for (const [user, names] of sent) {
          actAs(user);
          const view = (await LandingPage()).props as View;
          expect(
            view.pendingVertretungRequests?.map((r) => r.childNameText),
          ).toEqual(names);
          expect(
            view.pendingIndirectRequests?.map((r) => r.childNameText),
          ).toEqual(names);
        }
      });

      it("refuses both hand-overs of the month with the same message", async () => {
        for (const [user, name] of [
          [sb, MATCHING],
          [other, UNKNOWN],
        ] as const) {
          actAs(user);
          ok(await createVertretungRequestAction(vertretung(name)));
          expect(
            await submitMonthlyReportAction(await asShown(user.id, november)),
          ).toEqual({ ok: false, error: ONE_OPEN });
        }
        expect(await prisma.monthlyReport.count()).toBe(0);
      });

      it("bills the matched Vertretung in the cost-bearer export, as before", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));

        actAs(admin);
        const { files } = ok(
          await generateCostBearerExportAction({
            childId: child.id,
            format: "csv",
            scope: "combined",
            from: { year: 2026, month: 11 },
            to: { year: 2026, month: 11 },
            fillWithIndirect: false,
            embedSignatures: false,
            exportWithoutUnsigned: false,
          }),
        );
        const rows = Buffer.from(files[0].base64, "base64")
          .toString("utf-8")
          .split("\r\n")
          .map((line) => line.split(";"));
        expect(rows.find((cells) => cells[1] === "02.11.26")?.[3]).toBe("4,00");
      });

      it("doesn't match a child whose school is off that day: the admin's decision refuses the day", async () => {
        const plan = await createHolidayPlan({
          holidays: [
            { name: "Herbstferien", startDate: MONDAY, endDate: MONDAY },
          ],
        });
        const school = await createSchool({ holidayPlanId: plan.id });
        await prisma.child.update({
          where: { id: child.id },
          data: { schoolId: school.id },
        });
        actAs(sb);

        expect(
          await createVertretungRequestAction(vertretung(MATCHING)),
        ).toEqual(QUEUED);

        const request = await requestOf(sb);
        expect(request).toMatchObject({
          status: PendingVertretungStatus.PENDING,
          matchedChildId: null,
          awaitingAdminCheck: false,
        });
        expect(await prisma.event.count()).toBe(0);
        actAs(admin);
        expect(
          await resolveVertretungRequestAction(request.id, {
            childId: child.id,
          }),
        ).toEqual({
          ok: false,
          error: "Am 2. November ist schulfrei (Herbstferien).",
        });
      });

      it("sends a second Vertretung for the child at an overlapping time to the admin instead of refusing it", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));

        expect(
          await createVertretungRequestAction(
            vertretung(MATCHING, "10:00", "11:00"),
          ),
        ).toEqual(QUEUED);

        expect(
          await prisma.pendingVertretungRequest.findMany({
            select: { status: true, matchedChildId: true, startTime: true },
            orderBy: { startTime: "asc" },
          }),
        ).toEqual([
          {
            status: PendingVertretungStatus.RESOLVED,
            matchedChildId: child.id,
            startTime: "08:00",
          },
          {
            status: PendingVertretungStatus.PENDING,
            matchedChildId: null,
            startTime: "10:00",
          },
        ]);
        expect(await prisma.event.count()).toBe(1);
      });

      it("sends second indirect service for the child at an overlapping time to the admin instead of saving it twice", async () => {
        actAs(sb);
        expect(
          await createIndirectEventByNameAction(indirect(MATCHING)),
        ).toEqual(QUEUED);

        expect(
          await createIndirectEventByNameAction({
            ...indirect(MATCHING),
            startTime: "13:30",
            endTime: "14:30",
          }),
        ).toEqual(QUEUED);

        expect(
          await prisma.pendingVertretungRequest.findMany({
            select: {
              status: true,
              matchedChildId: true,
              awaitingAdminCheck: true,
              startTime: true,
            },
            orderBy: { startTime: "asc" },
          }),
        ).toEqual([
          {
            status: PendingVertretungStatus.RESOLVED,
            matchedChildId: child.id,
            awaitingAdminCheck: true,
            startTime: "13:00",
          },
          {
            status: PendingVertretungStatus.PENDING,
            matchedChildId: null,
            awaitingAdminCheck: false,
            startTime: "13:30",
          },
        ]);
        expect(
          await prisma.event.findMany({
            select: { type: true, childId: true, startTime: true },
          }),
        ).toEqual([
          { type: "INDIRECT", childId: child.id, startTime: "13:00" },
        ]);
      });

      it("matches a second Vertretung for the child at another time and withdrawing it keeps the first one", async () => {
        actAs(sb);
        ok(
          await createVertretungRequestAction(
            vertretung(MATCHING, "08:00", "10:00"),
          ),
        );
        expect(
          await createVertretungRequestAction(
            vertretung(MATCHING, "13:00", "14:00"),
          ),
        ).toEqual(QUEUED);

        const [first, second] = await prisma.pendingVertretungRequest.findMany({
          orderBy: { startTime: "asc" },
        });
        for (const request of [first, second]) {
          expect(request).toMatchObject({
            status: PendingVertretungStatus.RESOLVED,
            matchedChildId: child.id,
            awaitingAdminCheck: true,
          });
        }

        ok(await deleteOwnVertretungRequestAction(second.id));

        expect(
          await prisma.event.findMany({
            select: { requestId: true, deleted: true },
            orderBy: { startTime: "asc" },
          }),
        ).toEqual([
          { requestId: first.id, deleted: false },
          { requestId: second.id, deleted: true },
        ]);
      });

      it("still saves at once, and shows, a Vertretung an admin planned for the Schulbegleiter", async () => {
        await createVertretung(child.id, sbProfileId);
        actAs(sb);

        expect(
          await createVertretungRequestAction(vertretung(MATCHING)),
        ).toEqual({ ok: true, data: { status: "CREATED" } });

        const page = await startPage(sb, MATCHING);
        expect(page.events).toEqual([
          expect.objectContaining({ type: "WORK", childId: child.id }),
        ]);
        expect(page.pendingVertretungRequests).toEqual([]);
      });
    });

    describe("withdrawing a matched request the admin has not checked yet", () => {
      it("works as for an open request: the entry and the request go", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));
        ok(await createIndirectEventByNameAction(indirect(MATCHING)));
        actAs(other);
        ok(await createVertretungRequestAction(vertretung(UNKNOWN)));

        actAs(sb);
        for (const request of await prisma.pendingVertretungRequest.findMany({
          where: { substituteUserId: sb.id },
        })) {
          expect(await deleteOwnVertretungRequestAction(request.id)).toEqual({
            ok: true,
            data: undefined,
          });
        }
        actAs(other);
        expect(
          await deleteOwnVertretungRequestAction((await requestOf(other)).id),
        ).toEqual({ ok: true, data: undefined });

        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
        expect(await prisma.vertretung.count()).toBe(0);
        expect(
          await prisma.event.findMany({
            select: { type: true, deleted: true },
            orderBy: { type: "asc" },
          }),
        ).toEqual([
          { type: "WORK", deleted: true },
          { type: "INDIRECT", deleted: true },
        ]);
        const actions = (await auditRecords()).map((r) => r.action);
        expect(actions).toEqual(
          expect.arrayContaining([
            "VERTRETUNG_REQUEST_WITHDRAWN",
            "INDIRECT_REQUEST_WITHDRAWN",
            "ENTRY_DELETED",
          ]),
        );
      });

      it("is refused to another Schulbegleiter, and nothing changes", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));
        const request = await requestOf(sb);
        const before = await databaseSnapshot();

        actAs(other);
        expect(await deleteOwnVertretungRequestAction(request.id)).toEqual({
          ok: false,
          error: "Keine Berechtigung.",
        });

        expect(await databaseSnapshot()).toEqual(before);
      });
    });

    describe("an admin confirming matched requests", () => {
      it("lists open and matched requests in one list by date, each match with the child, its school, cost bearer, pool and Schulbegleitung", async () => {
        const school = await createSchool({ name: "Grundschule am Hang" });
        const costBearer = await createCostBearer({ name: "Bezirk Beispiel" });
        const pool = await createPool({ name: "Pool Hang" });
        await prisma.child.update({
          where: { id: child.id },
          data: {
            schoolId: school.id,
            kostentraegerId: costBearer.id,
            poolId: pool.id,
          },
        });
        const regular = await createSchoolAssistant();
        await assign(child.id, regular.profile.id, 1);
        actAs(other);
        ok(
          await createVertretungRequestAction({
            ...vertretung(UNKNOWN),
            date: "2026-11-03",
          }),
        );
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));
        ok(await createIndirectEventByNameAction(indirect(MATCHING)));

        const matchedChild = {
          id: child.id,
          firstName: "Lina",
          lastName: "Beispielkind",
          schoolName: "Grundschule am Hang",
          kostentraegerName: "Bezirk Beispiel",
          poolName: "Pool Hang",
          assistantNames: [regular.profile.name],
        };
        const ids = Object.fromEntries(
          (
            await prisma.pendingVertretungRequest.findMany({
              select: { id: true, kind: true, childNameText: true },
            })
          ).map((r) => [`${r.kind} ${r.childNameText}`, r.id]),
        );
        expect(await VertretungRequestsFacade.listQueue("VERTRETUNG")).toEqual([
          {
            id: ids[`VERTRETUNG ${MATCHING}`],
            state: "match",
            date: MONDAY,
            startTime: "08:00",
            endTime: "12:00",
            substituteUserName: sb.name,
            childNameText: MATCHING,
            matchingChildCount: null,
            note: null,
            child: matchedChild,
          },
          {
            id: ids[`VERTRETUNG ${UNKNOWN}`],
            state: "open",
            date: "2026-11-03",
            startTime: "08:00",
            endTime: "12:00",
            substituteUserName: other.name,
            childNameText: UNKNOWN,
            matchingChildCount: 0,
            note: null,
            child: null,
          },
        ]);
        expect(await VertretungRequestsFacade.listQueue("INDIRECT")).toEqual([
          {
            id: ids[`INDIRECT ${MATCHING}`],
            state: "match",
            date: MONDAY,
            startTime: "13:00",
            endTime: "14:00",
            substituteUserName: sb.name,
            childNameText: MATCHING,
            matchingChildCount: null,
            note: NOTE,
            child: matchedChild,
          },
        ]);
      });

      it("offers every child in the picker with the same values, and nothing else of the child", async () => {
        await prisma.child.update({
          where: { id: child.id },
          data: { bescheid: "Bescheid 2026", bemerkung: "Allergie" },
        });

        expect(await VertretungRequestsFacade.listChildOptions()).toEqual([
          {
            id: child.id,
            firstName: "Lina",
            lastName: "Beispielkind",
            schoolName: null,
            kostentraegerName: null,
            poolName: null,
            assistantNames: [],
          },
        ]);
      });

      it.each([Role.ADMIN, Role.OWNER])(
        "lets an %s check them all at once, and the Schulbegleiter then sees them assigned",
        async (role) => {
          const checker = await createUser(role);
          actAs(sb);
          ok(await createVertretungRequestAction(vertretung(MATCHING)));
          ok(await createIndirectEventByNameAction(indirect(MATCHING)));
          const [vertretungRequest, indirectRequest] =
            await prisma.pendingVertretungRequest.findMany({
              orderBy: { startTime: "asc" },
            });

          actAs(checker);
          expect(
            await markRequestsCheckedAction({
              ids: [vertretungRequest.id, indirectRequest.id],
            }),
          ).toEqual({ ok: true, data: { checked: 2 } });

          expect(
            await prisma.pendingVertretungRequest.count({
              where: { awaitingAdminCheck: true },
            }),
          ).toBe(0);
          const records = await auditRecords({
            action: {
              in: ["VERTRETUNG_REQUEST_CHECKED", "INDIRECT_REQUEST_CHECKED"],
            },
          });
          expect(records).toEqual([
            expect.objectContaining({
              action: "VERTRETUNG_REQUEST_CHECKED",
              actorUserId: checker.id,
              objectId: vertretungRequest.id,
              childId: child.id,
              subjectUserId: sb.id,
            }),
            expect.objectContaining({
              action: "INDIRECT_REQUEST_CHECKED",
              actorUserId: checker.id,
              objectId: indirectRequest.id,
              childId: child.id,
              subjectUserId: sb.id,
            }),
          ]);

          const page = await startPage(sb, MATCHING);
          expect(page.events).toEqual([
            expect.objectContaining({ type: "WORK", childId: child.id }),
            expect.objectContaining({ type: "INDIRECT", childId: child.id }),
          ]);
          expect(page.substituteOn).toEqual([
            expect.objectContaining({
              childId: child.id,
              date: MONDAY,
              startTime: "08:00",
              endTime: "12:00",
              sbRequestId: "<request>",
            }),
          ]);
          expect(page.pendingVertretungRequests).toEqual([
            expect.objectContaining({ status: "RESOLVED" }),
          ]);
          expect(page.pendingIndirectRequests).toEqual([]);

          actAs(sb);
          ok(await submitMonthlyReportAction(await asShown(sb.id, november)));
        },
      );

      it("lets the Schulbegleiter of an assigned open request see it the same way", async () => {
        actAs(other);
        ok(await createVertretungRequestAction(vertretung(UNKNOWN)));
        actAs(admin);
        ok(
          await resolveVertretungRequestAction((await requestOf(other)).id, {
            childId: child.id,
          }),
        );

        const page = await startPage(other, UNKNOWN);
        expect(page.events).toEqual([
          expect.objectContaining({ type: "WORK", childId: child.id }),
        ]);
        expect(page.substituteOn).toEqual([
          expect.objectContaining({
            childId: child.id,
            sbRequestId: "<request>",
          }),
        ]);
        expect(page.pendingVertretungRequests).toEqual([
          expect.objectContaining({ status: "RESOLVED" }),
        ]);
      });

      it("refuses a Schulbegleiter and anonymous callers, and nothing changes", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));
        const request = await requestOf(sb);
        const before = await databaseSnapshot();

        actAs(sb);
        await expect(
          markRequestsCheckedAction({ ids: [request.id] }),
        ).rejects.toThrow("not an admin");
        actAs(null);
        await expect(
          markRequestsCheckedAction({ ids: [request.id] }),
        ).rejects.toThrow("not signed in");

        expect(await databaseSnapshot()).toEqual(before);
      });

      it("refuses a check while another admin checks the same request, and records nothing", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));
        const request = await requestOf(sb);
        actAs(admin);

        const { outcome, result } = await whileHeld(
          // Another admin's check of the request, not committed yet.
          (tx: Prisma.TransactionClient) =>
            tx.pendingVertretungRequest.update({
              where: { id: request.id },
              data: { awaitingAdminCheck: false },
            }),
          () => markRequestsCheckedAction({ ids: [request.id] }),
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual({
          ok: false,
          error:
            "Diese Zuordnungen wurden gerade bestätigt, geändert oder zurückgezogen. Bitte laden Sie die Seite neu.",
        });
        expect(
          await auditRecords({ action: "VERTRETUNG_REQUEST_CHECKED" }),
        ).toEqual([]);
      });

      it("refuses requests that wait for no check: checked, withdrawn, open or unknown", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(MATCHING)));
        ok(await createIndirectEventByNameAction(indirect(MATCHING)));
        actAs(other);
        ok(await createVertretungRequestAction(vertretung(UNKNOWN)));
        const [checked, withdrawn] =
          await prisma.pendingVertretungRequest.findMany({
            where: { substituteUserId: sb.id },
            orderBy: { startTime: "asc" },
          });
        const open = await requestOf(other);
        actAs(admin);
        ok(await markRequestsCheckedAction({ ids: [checked.id] }));
        actAs(sb);
        ok(await deleteOwnVertretungRequestAction(withdrawn.id));
        const before = await databaseSnapshot();

        actAs(admin);
        for (const ids of [
          [checked.id],
          [withdrawn.id],
          [open.id],
          ["no-such-request"],
        ]) {
          expect(await markRequestsCheckedAction({ ids })).toEqual(
            ALREADY_CHECKED,
          );
        }
        expect(await markRequestsCheckedAction({ ids: [] })).toEqual({
          ok: false,
          error: "Keine Einträge ausgewählt.",
        });

        expect(await databaseSnapshot()).toEqual(before);
      });
    });

    // "Anderes Kind" and "Ablehnen" on a match in Handlungsbedarf, and an
    // admin deleting its entry elsewhere (decided 2026-12-23): the match's
    // entry goes. The Schulbegleiter then sees what
    // they see after an admin assigned or declined an open request, or,
    // after the delete, still an open request.
    describe.each([
      {
        kind: PendingRequestKind.VERTRETUNG,
        send: (name: string) => createVertretungRequestAction(vertretung(name)),
        resolve: resolveVertretungRequestAction,
        reject: rejectVertretungRequestAction,
        type: "WORK",
      },
      {
        kind: PendingRequestKind.INDIRECT,
        send: (name: string) => createIndirectEventByNameAction(indirect(name)),
        resolve: resolveIndirectRequestAction,
        reject: rejectIndirectRequestAction,
        type: "INDIRECT",
      },
    ])(
      "an admin taking back a match of $kind",
      ({ kind, send, resolve, reject, type }) => {
        let ella: Awaited<ReturnType<typeof createChild>>;

        beforeEach(async () => {
          ella = await createChild({ firstName: "Ella", lastName: "Beispiel" });
          await createSchedule(ella.id, {
            startTime: "09:00",
            endTime: "11:00",
          });
        });

        /** The Schulbegleiter's entries, matched or assigned. */
        const entriesOf = (user: TestUser) =>
          prisma.event.findMany({
            where: { userId: user.id },
            select: { type: true, childId: true, deleted: true },
            orderBy: [{ deleted: "desc" }, { createdAt: "asc" }],
          });

        it.each([Role.ADMIN, Role.OWNER])(
          "lets an %s choose another child: the match's entry goes, and the Schulbegleiter sees the other child as after an assignment",
          async (role) => {
            const deciding = await createUser(role);
            actAs(sb);
            ok(await send(MATCHING));
            actAs(other);
            ok(await send(UNKNOWN));
            const request = await requestOf(sb);

            actAs(deciding);
            expect(
              await reassignMatchedRequestAction(request.id, {
                childId: ella.id,
              }),
            ).toEqual({ ok: true, data: undefined });
            ok(
              await resolve((await requestOf(other)).id, { childId: ella.id }),
            );

            expect(await startPage(sb, MATCHING)).toEqual(
              await startPage(other, UNKNOWN),
            );
            expect((await startPage(sb, MATCHING)).events).toEqual([
              expect.objectContaining({ type, childId: ella.id }),
            ]);
            expect(await entriesOf(sb)).toEqual([
              { type, childId: child.id, deleted: true },
              { type, childId: ella.id, deleted: false },
            ]);
            expect(await requestOf(sb)).toMatchObject({
              status: PendingVertretungStatus.RESOLVED,
              resolvedChildId: ella.id,
              resolvedByUserId: deciding.id,
              matchedChildId: null,
              awaitingAdminCheck: false,
            });
            expect(await VertretungRequestsFacade.listQueue(kind)).toEqual([]);
            // Recorded as a match taken back, then an assignment, with no
            // typed name or note in the records.
            const records = await auditRecords({ objectId: request.id });
            expect(records.map((r) => r.action).slice(1)).toEqual([
              `${kind}_REQUEST_UNMATCHED`,
              `${kind}_REQUEST_RESOLVED`,
            ]);
            expect(records[1]).toMatchObject({
              actorUserId: deciding.id,
              childId: child.id,
              subjectUserId: sb.id,
              details: expect.objectContaining({ reason: "other-child" }),
            });
            expect(records[2]).toMatchObject({ childId: ella.id });
            expect(
              await auditRecords({
                action: "ENTRY_DELETED",
                childId: child.id,
              }),
            ).toEqual([
              expect.objectContaining({
                actorUserId: deciding.id,
                details: expect.objectContaining({
                  reason: "match-other-child",
                  requestId: request.id,
                }),
              }),
            ]);
            const details = records.map((r) => r.details);
            expect(JSON.stringify(details)).not.toContain(MATCHING);
            expect(JSON.stringify(details)).not.toContain(NOTE);

            actAs(sb);
            ok(await submitMonthlyReportAction(await asShown(sb.id, november)));
          },
        );

        it.each([Role.ADMIN, Role.OWNER])(
          "lets an %s decline it: the match's entry goes, and the Schulbegleiter sees it as declined",
          async (role) => {
            const deciding = await createUser(role);
            actAs(sb);
            ok(await send(MATCHING));
            actAs(other);
            ok(await send(UNKNOWN));
            const request = await requestOf(sb);

            actAs(deciding);
            expect(await rejectMatchedRequestAction(request.id)).toEqual({
              ok: true,
              data: undefined,
            });
            ok(await reject((await requestOf(other)).id));

            expect(await startPage(sb, MATCHING)).toEqual(
              await startPage(other, UNKNOWN),
            );
            expect(await entriesOf(sb)).toEqual([
              { type, childId: child.id, deleted: true },
            ]);
            expect(await requestOf(sb)).toMatchObject({
              status: PendingVertretungStatus.REJECTED,
              resolvedChildId: null,
              resolvedByUserId: deciding.id,
              matchedChildId: null,
              awaitingAdminCheck: false,
            });
            expect(await VertretungRequestsFacade.listQueue(kind)).toEqual([]);
            const records = await auditRecords({ objectId: request.id });
            expect(records.map((r) => r.action).slice(1)).toEqual([
              `${kind}_REQUEST_UNMATCHED`,
              `${kind}_REQUEST_REJECTED`,
            ]);
            expect(records[1]).toMatchObject({
              actorUserId: deciding.id,
              details: expect.objectContaining({ reason: "rejected" }),
            });

            actAs(sb);
            ok(await submitMonthlyReportAction(await asShown(sb.id, november)));
          },
        );

        it("refuses both to a Schulbegleiter and to anonymous callers, and nothing changes", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          const request = await requestOf(sb);
          const before = await databaseSnapshot();

          for (const caller of [sb, other]) {
            actAs(caller);
            await expect(
              reassignMatchedRequestAction(request.id, { childId: ella.id }),
            ).rejects.toThrow("not an admin");
            await expect(
              rejectMatchedRequestAction(request.id),
            ).rejects.toThrow("not an admin");
          }
          actAs(null);
          await expect(
            reassignMatchedRequestAction(request.id, { childId: ella.id }),
          ).rejects.toThrow("not signed in");
          await expect(rejectMatchedRequestAction(request.id)).rejects.toThrow(
            "not signed in",
          );

          expect(await databaseSnapshot()).toEqual(before);
        });

        it("refuses both for a request that waits for no confirmation: confirmed, withdrawn, open, declined or unknown, and nothing changes", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          ok(
            await (kind === PendingRequestKind.VERTRETUNG
              ? createVertretungRequestAction({
                  ...vertretung(MATCHING),
                  date: "2026-11-03",
                })
              : createIndirectEventByNameAction({
                  ...indirect(MATCHING),
                  date: "2026-11-03",
                })),
          );
          actAs(other);
          ok(await send(UNKNOWN));
          ok(await send(UNKNOWN));
          const [confirmed, withdrawn] =
            await prisma.pendingVertretungRequest.findMany({
              where: { substituteUserId: sb.id },
              orderBy: { date: "asc" },
            });
          // Two alike: one stays open, the other is declined.
          const [open, declined] =
            await prisma.pendingVertretungRequest.findMany({
              where: { substituteUserId: other.id },
            });
          actAs(admin);
          ok(await reject(declined.id));
          actAs(admin);
          ok(await markRequestsCheckedAction({ ids: [confirmed.id] }));
          actAs(sb);
          ok(await deleteOwnVertretungRequestAction(withdrawn.id));
          const before = await databaseSnapshot();

          actAs(admin);
          for (const id of [
            confirmed.id,
            withdrawn.id,
            open.id,
            declined.id,
            "no-such-request",
          ]) {
            expect(
              await reassignMatchedRequestAction(id, { childId: ella.id }),
            ).toEqual(MATCH_GONE);
            expect(await rejectMatchedRequestAction(id)).toEqual(MATCH_GONE);
          }

          expect(await databaseSnapshot()).toEqual(before);
        });

        it("refuses the child it is matched to as the other child, and nothing changes", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          const request = await requestOf(sb);
          const before = await databaseSnapshot();

          actAs(admin);
          expect(
            await reassignMatchedRequestAction(request.id, {
              childId: child.id,
            }),
          ).toEqual({
            ok: false,
            error:
              "Dieses Kind ist bereits zugeordnet. Bitte wählen Sie ein anderes Kind, oder bestätigen Sie die Zuordnung.",
          });

          expect(await databaseSnapshot()).toEqual(before);
        });

        it("keeps the match when the other child is refused, as an assignment is: the Schulbegleiter has an entry for it at that time", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          const request = await requestOf(sb);
          await createEntry({
            userId: sb.id,
            childId: ella.id,
            date: MONDAY,
            startTime: "08:00",
            endTime: "15:00",
          });
          const before = await databaseSnapshot();

          actAs(admin);
          expect(
            await reassignMatchedRequestAction(request.id, {
              childId: ella.id,
            }),
          ).toEqual({
            ok: false,
            error: expect.stringContaining("08:00–15:00"),
          });

          expect(await databaseSnapshot()).toEqual(before);
          expect(
            (await VertretungRequestsFacade.listQueue(kind)).map(
              (r) => r.state,
            ),
          ).toEqual(["match"]);
        });

        it("waits for a confirmation of the same match by another admin, then refuses, and records nothing", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          const request = await requestOf(sb);
          actAs(admin);

          const { outcome, result } = await whileHeld(
            // Another admin's confirmation of the match, not committed yet.
            (tx: Prisma.TransactionClient) =>
              tx.pendingVertretungRequest.update({
                where: { id: request.id },
                data: { awaitingAdminCheck: false },
              }),
            () => rejectMatchedRequestAction(request.id),
          );

          expect(outcome).toBe("waiting");
          expect(result).toEqual(MATCH_GONE);
          expect(await entriesOf(sb)).toEqual([
            { type, childId: child.id, deleted: false },
          ]);
          expect(
            await auditRecords({ action: `${kind}_REQUEST_UNMATCHED` }),
          ).toEqual([]);
        });

        it("sends the request back to the list as open when an admin deletes the match's entry elsewhere, and the Schulbegleiter still sees it as open", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          // The other one is sent a millisecond later.
          vi.setSystemTime(Date.now() + 1);
          actAs(other);
          ok(await send(UNKNOWN));
          const request = await requestOf(sb);
          const entry = await prisma.event.findFirstOrThrow({
            where: { requestId: request.id },
          });
          const otherPage = await startPage(other, UNKNOWN);

          actAs(admin);
          ok(await deleteWorkEventAsAdminAction(entry.id));

          expect(await requestOf(sb)).toMatchObject({
            status: PendingVertretungStatus.PENDING,
            matchedChildId: null,
            resolvedChildId: null,
            awaitingAdminCheck: false,
          });
          expect(await entriesOf(sb)).toEqual([
            { type, childId: child.id, deleted: true },
          ]);
          expect(
            (await VertretungRequestsFacade.listQueue(kind)).map((r) => [
              r.state,
              r.childNameText,
              r.matchingChildCount,
            ]),
          ).toEqual([
            ["open", MATCHING, 1],
            ["open", UNKNOWN, 0],
          ]);
          expect(await startPage(sb, MATCHING)).toEqual(otherPage);
          expect(
            (await auditRecords({ objectId: request.id }))
              .slice(1)
              .map((r) => [r.action, r.details]),
          ).toEqual([
            [
              `${kind}_REQUEST_UNMATCHED`,
              expect.objectContaining({ reason: "entry-deleted" }),
            ],
          ]);

          // From there on as any open request: an admin assigns it.
          actAs(admin);
          ok(await resolve(request.id, { childId: ella.id }));
          expect(await entriesOf(sb)).toEqual([
            { type, childId: child.id, deleted: true },
            { type, childId: ella.id, deleted: false },
          ]);
        });

        it("leaves a confirmed match as it is when an admin deletes its entry", async () => {
          actAs(sb);
          ok(await send(MATCHING));
          const request = await requestOf(sb);
          actAs(admin);
          ok(await markRequestsCheckedAction({ ids: [request.id] }));
          const entry = await prisma.event.findFirstOrThrow({
            where: { requestId: request.id },
          });

          ok(await deleteWorkEventAsAdminAction(entry.id));

          expect(await requestOf(sb)).toMatchObject({
            status: PendingVertretungStatus.RESOLVED,
            matchedChildId: child.id,
            awaitingAdminCheck: false,
          });
          expect(
            await auditRecords({ action: `${kind}_REQUEST_UNMATCHED` }),
          ).toEqual([]);
        });
      },
    );

    it("keeps another match of the day when an admin declines one", async () => {
      actAs(sb);
      ok(
        await createVertretungRequestAction(
          vertretung(MATCHING, "08:00", "10:00"),
        ),
      );
      ok(
        await createVertretungRequestAction(
          vertretung(MATCHING, "10:30", "11:30"),
        ),
      );
      const [first, second] = await prisma.pendingVertretungRequest.findMany({
        orderBy: { startTime: "asc" },
      });

      actAs(admin);
      ok(await rejectMatchedRequestAction(second.id));

      expect(
        await prisma.event.findMany({
          select: { requestId: true, deleted: true },
          orderBy: { startTime: "asc" },
        }),
      ).toEqual([
        { requestId: first.id, deleted: false },
        { requestId: second.id, deleted: true },
      ]);
    });

    // Which children a typed name stands for at once: those the
    // Schulbegleiter's own views show them, and no others.
    describe("the children the Schulbegleiter sees", () => {
      const CREATED = { ok: true, data: { status: "CREATED" } };

      it("include a child of a Vertretung they reported that day, once an admin has checked it", async () => {
        actAs(sb);
        ok(
          await createVertretungRequestAction(
            vertretung(MATCHING, "08:00", "10:00"),
          ),
        );
        actAs(admin);
        ok(
          await markRequestsCheckedAction({ ids: [(await requestOf(sb)).id] }),
        );

        actAs(sb);
        expect(
          await createVertretungRequestAction(
            vertretung(MATCHING, "10:00", "12:00"),
          ),
        ).toEqual(CREATED);
        expect((await startPage(sb, MATCHING)).substituteOn).toEqual([
          expect.objectContaining({ startTime: "08:00", endTime: "10:00" }),
          expect.objectContaining({ startTime: "10:00", endTime: "12:00" }),
        ]);
      });

      it("include a child planned for them without times, and one assigned on another day of the week", async () => {
        const { profile } = await createSchoolAssistant();
        await assign(child.id, profile.id, 0, {
          startTime: null,
          endTime: null,
        });
        await createVertretung(child.id, sbProfileId, {
          replacedProfileId: profile.id,
          startTime: null,
          endTime: null,
        });
        const friday = await createChild({
          firstName: "Ella",
          lastName: "Freitag",
        });
        await assign(friday.id, sbProfileId, 4);

        actAs(sb);
        expect(
          await createVertretungRequestAction(vertretung(MATCHING)),
        ).toEqual(CREATED);
        expect(
          await createVertretungRequestAction(
            vertretung("Ella Freitag", "13:00", "14:00"),
          ),
        ).toEqual(CREATED);
      });

      it("don't include a child whose Zuweisung has ended before the week", async () => {
        await assign(child.id, sbProfileId);
        await prisma.assignmentPlan.create({
          data: {
            childId: child.id,
            profileId: sbProfileId,
            weekday: 0,
            validFrom: new Date("2026-10-26T00:00:00.000Z"),
          },
        });

        actAs(sb);
        expect(
          await createVertretungRequestAction(vertretung(MATCHING)),
        ).toEqual(QUEUED);
      });
    });

    // A name of a child the Schulbegleiter supports that another child has
    // too: saved at once on their own child, exactly as a name no other child
    // has; the admins get a note in Handlungsbedarf (decided 2026-12-23).
    // Until then such a name went to the admins' queue.
    describe("a name of the Schulbegleiter's own child that another child has too", () => {
      const SHARED = { firstName: "Kian", lastName: "Zweifach" };
      const SINGLE = { firstName: "Lio", lastName: "Einzeln" };
      const nameOf = (c: { firstName: string; lastName: string }) =>
        `${c.firstName} ${c.lastName}`;
      let ownShared: Awaited<ReturnType<typeof createChild>>;
      let twin: Awaited<ReturnType<typeof createChild>>;

      beforeEach(async () => {
        // The same Zuweisung and Stundenplan for each Schulbegleiter's own
        // child; only the twin, a child of neither, has a name in common.
        ownShared = await createChild(SHARED);
        const ownSingle = await createChild(SINGLE);
        twin = await createChild(SHARED);
        const otherProfile =
          await prisma.schoolAssistantProfile.findUniqueOrThrow({
            where: { userId: other.id },
          });
        for (const [own, profileId] of [
          [ownShared, sbProfileId],
          [ownSingle, otherProfile.id],
        ] as const) {
          await assign(own.id, profileId);
          await createSchedule(own.id, {
            startTime: "08:00",
            endTime: "12:00",
          });
        }
      });

      /**
       * The start page with everything that differs between two
       * Schulbegleiter replaced: who they are, their child's name, ids and
       * signature keys (UUIDs), and the times rows were written.
       */
      async function ownChildPage(
        user: TestUser,
        own: { firstName: string; lastName: string },
      ) {
        actAs(user);
        const { currentUser, ...view } = (await LandingPage()).props as View;
        expect(currentUser.id).toBe(user.id);
        const text = JSON.stringify(view)
          .split(nameOf(own))
          .join("<name>")
          .split(own.firstName)
          .join("<first>")
          .split(own.lastName)
          .join("<last>")
          .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<uuid>")
          .replace(/"(createdAt|updatedAt)":"[^"]+"/g, '"$1":"<time>"');
        return JSON.parse(text) as Record<string, unknown>;
      }

      async function sharedNameChecks() {
        return prisma.sharedNameCheck.findMany({
          select: { event: { select: { type: true, childId: true } } },
        });
      }

      it.each([
        {
          kind: "a Vertretung",
          send: (name: string) =>
            createVertretungRequestAction(vertretung(name)),
          answer: { ok: true, data: { status: "CREATED" } },
          type: "WORK",
        },
        {
          kind: "indirect service",
          send: (name: string) =>
            createIndirectEventByNameAction(indirect(name)),
          answer: { ok: true, data: { status: "CREATED" } },
          type: "INDIRECT",
        },
      ])(
        "saves $kind on the own child at once, shows and hands it over exactly as for a name no other child has",
        async ({ send, answer, type }) => {
          actAs(sb);
          expect(await send(nameOf(SHARED))).toEqual(answer);
          actAs(other);
          expect(await send(nameOf(SINGLE))).toEqual(answer);

          const shared = await ownChildPage(sb, SHARED);
          const single = await ownChildPage(other, SINGLE);
          expect(shared).toEqual(single);
          expect(shared.events).toEqual([
            expect.objectContaining({ type, childId: "<uuid>" }),
          ]);
          expect(shared.pendingIndirectRequests).toEqual([]);
          expect(
            (shared.pendingVertretungRequests as { status: string }[]).map(
              (r) => r.status,
            ),
          ).toEqual(type === "WORK" ? ["RESOLVED"] : []);

          // The admins get a note on the entry, on the own child.
          expect(await sharedNameChecks()).toEqual([
            { event: { type, childId: ownShared.id } },
          ]);
          // The hand-over doesn't wait for it.
          for (const user of [sb, other]) {
            actAs(user);
            ok(
              await submitMonthlyReportAction(await asShown(user.id, november)),
            );
          }
          expect(await prisma.monthlyReport.count()).toBe(2);
        },
      );

      it("lists the note in the list of its kind with the own child and what tells it apart", async () => {
        actAs(sb);
        ok(await createIndirectEventByNameAction(indirect(nameOf(SHARED))));

        expect(await VertretungRequestsFacade.listQueue("INDIRECT")).toEqual([
          {
            id: (await prisma.sharedNameCheck.findFirstOrThrow()).id,
            state: "sharedName",
            date: MONDAY,
            startTime: "13:00",
            endTime: "14:00",
            substituteUserName: sb.name,
            childNameText: null,
            matchingChildCount: null,
            note: NOTE,
            child: {
              id: ownShared.id,
              ...SHARED,
              schoolName: null,
              kostentraegerName: null,
              poolName: null,
              assistantNames: [
                (
                  await prisma.schoolAssistantProfile.findUniqueOrThrow({
                    where: { id: sbProfileId },
                  })
                ).name,
              ],
            },
          },
        ]);
        // Not in the list of Vertretungen.
        expect(await VertretungRequestsFacade.listQueue("VERTRETUNG")).toEqual(
          [],
        );
      });

      it("writes no note for the twin's own Schulbegleiter, nor for a name no other child has", async () => {
        actAs(other);
        ok(await createVertretungRequestAction(vertretung(nameOf(SINGLE))));
        ok(await createIndirectEventByNameAction(indirect(nameOf(SINGLE))));

        expect(await sharedNameChecks()).toEqual([]);
        for (const kind of ["VERTRETUNG", "INDIRECT"] as const) {
          expect(await VertretungRequestsFacade.listQueue(kind)).toEqual([]);
        }
      });

      it.each([Role.ADMIN, Role.OWNER])(
        "lets an %s check the note, together with a matched request, and records it",
        async (role) => {
          const checker = await createUser(role);
          actAs(sb);
          ok(await createVertretungRequestAction(vertretung(nameOf(SHARED))));
          ok(await createIndirectEventByNameAction(indirect(MATCHING)));
          const toCheck = [
            ...(await VertretungRequestsFacade.listQueue("VERTRETUNG")),
            ...(await VertretungRequestsFacade.listQueue("INDIRECT")),
          ];
          const byReason = (state: string) =>
            toCheck.filter((r) => r.state === state).map((r) => r.id);
          const entry = await prisma.event.findFirstOrThrow({
            where: { childId: ownShared.id },
          });

          actAs(checker);
          expect(
            await markRequestsCheckedAction({
              ids: byReason("match"),
              sharedNameIds: byReason("sharedName"),
            }),
          ).toEqual({ ok: true, data: { checked: 2 } });

          expect(await prisma.sharedNameCheck.count()).toBe(0);
          for (const kind of ["VERTRETUNG", "INDIRECT"] as const) {
            expect(await VertretungRequestsFacade.listQueue(kind)).toEqual([]);
          }
          expect(
            await auditRecords({ action: "ENTRY_SHARED_NAME_CHECKED" }),
          ).toEqual([
            expect.objectContaining({
              actorUserId: checker.id,
              objectType: "Event",
              objectId: entry.id,
              childId: ownShared.id,
              subjectUserId: sb.id,
            }),
          ]);
          // The entry stays as it was.
          expect(
            await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
          ).toEqual(entry);
        },
      );

      it("lists the notes and requests of a day by time, then in the order they were sent, and confirms them all in that order", async () => {
        const sent: [TestUser, string, string, string][] = [
          [sb, MATCHING, "10:00", "12:00"],
          [sb, nameOf(SHARED), "08:00", "10:00"],
          [other, MATCHING, "08:00", "10:00"],
        ];
        for (const [user, name, start, end] of sent) {
          actAs(user);
          ok(await createVertretungRequestAction(vertretung(name, start, end)));
          // The next one is sent a millisecond later.
          vi.setSystemTime(Date.now() + 1);
        }

        const listed = await VertretungRequestsFacade.listQueue("VERTRETUNG");
        expect(
          listed.map((r) => [r.state, r.substituteUserName, r.startTime]),
        ).toEqual([
          ["sharedName", sb.name, "08:00"],
          ["match", other.name, "08:00"],
          ["match", sb.name, "10:00"],
        ]);

        // "Alle Zuordnungen bestätigen" sends the ids by state.
        actAs(admin);
        expect(
          await markRequestsCheckedAction({
            ids: listed.filter((r) => r.state === "match").map((r) => r.id),
            sharedNameIds: listed
              .filter((r) => r.state === "sharedName")
              .map((r) => r.id),
          }),
        ).toEqual({ ok: true, data: { checked: 3 } });

        const records = await auditRecords({
          action: {
            in: ["VERTRETUNG_REQUEST_CHECKED", "ENTRY_SHARED_NAME_CHECKED"],
          },
        });
        expect(records.map((r) => [r.action, r.subjectUserId])).toEqual([
          ["ENTRY_SHARED_NAME_CHECKED", sb.id],
          ["VERTRETUNG_REQUEST_CHECKED", other.id],
          ["VERTRETUNG_REQUEST_CHECKED", sb.id],
        ]);
      });

      it("refuses a Schulbegleiter and anonymous callers, and nothing changes", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(nameOf(SHARED))));
        const [{ id }] = await prisma.sharedNameCheck.findMany();
        const before = await databaseSnapshot();

        actAs(sb);
        await expect(
          markRequestsCheckedAction({ sharedNameIds: [id] }),
        ).rejects.toThrow("not an admin");
        actAs(null);
        await expect(
          markRequestsCheckedAction({ sharedNameIds: [id] }),
        ).rejects.toThrow("not signed in");

        expect(await databaseSnapshot()).toEqual(before);
      });

      it("refuses a note that is checked, or whose entry the Schulbegleiter withdrew", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(nameOf(SHARED))));
        ok(await createIndirectEventByNameAction(indirect(nameOf(SHARED))));
        const notes = await prisma.sharedNameCheck.findMany({
          select: { id: true, event: { select: { id: true, type: true } } },
        });
        const checked = notes.find((n) => n.event.type === "WORK")!;
        const withdrawn = notes.find((n) => n.event.type === "INDIRECT")!;
        actAs(admin);
        ok(await markRequestsCheckedAction({ sharedNameIds: [checked.id] }));
        actAs(sb);
        ok(await deleteEventAction(withdrawn.event.id));
        expect(await VertretungRequestsFacade.listQueue("INDIRECT")).toEqual(
          [],
        );
        const before = await databaseSnapshot();

        actAs(admin);
        for (const id of [checked.id, withdrawn.id, "no-such-note"]) {
          expect(
            await markRequestsCheckedAction({ sharedNameIds: [id] }),
          ).toEqual(ALREADY_CHECKED);
        }

        expect(await databaseSnapshot()).toEqual(before);
      });

      it("waits for the Schulbegleiter's hand-over lock before it checks the note", async () => {
        actAs(sb);
        ok(await createVertretungRequestAction(vertretung(nameOf(SHARED))));
        const [{ id }] = await prisma.sharedNameCheck.findMany();
        actAs(admin);

        const { outcome, result } = await whileHeld(
          (tx: Prisma.TransactionClient) =>
            tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${sb.id} FOR UPDATE`,
          () => markRequestsCheckedAction({ sharedNameIds: [id] }),
          {
            whileWaiting: async () => {
              expect(await prisma.sharedNameCheck.count()).toBe(1);
            },
          },
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual({ ok: true, data: { checked: 1 } });
      });

      it("goes with the entry when the Schulbegleiter is deleted", async () => {
        actAs(sb);
        ok(await createIndirectEventByNameAction(indirect(nameOf(SHARED))));
        expect(await prisma.sharedNameCheck.count()).toBe(1);

        await prisma.user.delete({ where: { id: sb.id } });

        expect(await prisma.sharedNameCheck.count()).toBe(0);
      });

      it("writes no note when the twin is only another planned child at the entered time, which decides it", async () => {
        await createVertretung(twin.id, sbProfileId, {
          startTime: "08:00",
          endTime: "12:00",
        });
        actAs(sb);

        expect(
          await createVertretungRequestAction(vertretung(nameOf(SHARED))),
        ).toEqual({ ok: true, data: { status: "CREATED" } });

        expect(
          await prisma.event.findMany({ select: { childId: true } }),
        ).toEqual([{ childId: twin.id }]);
        expect(await sharedNameChecks()).toEqual([]);
      });
    });
  },
);
