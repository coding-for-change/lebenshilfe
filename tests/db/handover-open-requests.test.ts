import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import {
  PendingRequestKind,
  PendingVertretungStatus,
  Role,
  type Prisma,
} from "@/generated/prisma";
import {
  createIndirectEventByNameAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import {
  createVertretungRequestAction,
  deleteOwnVertretungRequestAction,
  markRequestsCheckedAction,
  rejectIndirectRequestAction,
  rejectVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import { actAs, type TestUser } from "../session";
import { NON_BERLIN_TIME_ZONES, runInTimeZone } from "../time-zone";
import {
  SIGNATURE,
  auditRecords,
  createChild,
  createEntry,
  createMonthlyReport,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  whileHeld,
  asShown,
} from "./helpers";

// The hand-over of a month waits for the month's open requests (F11, decided
// 2026-12-21). A Schulbegleiter who records a Vertretung or indirect hours by
// a name that matches no single child sends a signed request into the admins'
// queue. Once an admin assigns it, it becomes a signed entry on its own day.
// Assigned after the month was handed over, it would be billed without being
// in the total the teacher signed. So the hand-over waits until every request
// of the Schulbegleiter for a day in that month is decided, and an admin
// can't assign a request into a month that is handed over already (requests
// sent before the rule). The hand-over and every submission of a request take
// the same lock (src/lib/month-handover.ts), so neither slips past the other.
// Generated test data only: every name is made up.

const MONDAY = "2026-11-02";
const NOTE = "Elterngespräch vorbereitet";
/** A name that matches no child exactly: the request goes to the queue. */
const UNKNOWN_NAME = "Lina B.";

const november = {
  year: 2026,
  month: 11,
  supervisorName: "Lehrkraft",
  signaturePngBase64: SIGNATURE,
};
/**
 * A key of the teacher's signature of the Schulbegleiter's November: each
 * hand-over gets one of its own.
 */
const novemberKey = (userId: string) =>
  `signatures/monthly/${userId}/2026-11-${randomUUID()}.png`;
/** Whether `key` is a key the app gives the Schulbegleiter's November. */
const isNovemberKey = (userId: string, key: string) =>
  new RegExp(`^signatures/monthly/${userId}/2026-11-[0-9a-f-]{36}\\.png$`).test(
    key,
  );

const ONE_OPEN =
  "Für diesen Monat ist noch 1 Antrag offen, den die Verwaltung zuordnen muss. Bitte warten Sie, bis er zugeordnet ist.";
const openRequests = (count: number) =>
  `Für diesen Monat sind noch ${count} Anträge offen, die die Verwaltung zuordnen muss. Bitte warten Sie, bis sie zugeordnet sind.`;
const ONE_CORRECTION =
  "Es gibt noch 1 offene Korrektur in diesem Monat. Bitte prüfen Sie sie zuerst.";
const LOCKED = {
  ok: false,
  error: "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.",
};
const ASSIGNED_TOO_LATE = {
  ok: false,
  error:
    "Der Monat wurde bereits an die Lehrkraft übergeben (November 2026). Der Antrag kann deshalb nicht mehr zugeordnet, nur noch abgelehnt werden.",
};

function vertretung(date = MONDAY, childNameText = UNKNOWN_NAME) {
  return {
    childNameText,
    date,
    startTime: "08:00",
    endTime: "12:00",
    signaturePngBase64: SIGNATURE,
  };
}

function indirect(date = MONDAY) {
  return {
    childNameText: UNKNOWN_NAME,
    date,
    startTime: "13:00",
    endTime: "14:00",
    note: NOTE,
    signaturePngBase64: SIGNATURE,
  };
}

describeDb("the hand-over waits for the month's open requests (F11)", () => {
  let admin: TestUser;
  let sb: TestUser;
  let other: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    sb = (await createSchoolAssistant()).user;
    other = (await createSchoolAssistant()).user;
    child = await createChild({ firstName: "Lina", lastName: "Beispielkind" });
  });

  /** `user` sends a Vertretung by a name for the queue; returns the request. */
  async function sendVertretung(user: TestUser, date = MONDAY) {
    actAs(user);
    ok(await createVertretungRequestAction(vertretung(date)));
    return prisma.pendingVertretungRequest.findFirstOrThrow({
      where: {
        substituteUserId: user.id,
        kind: PendingRequestKind.VERTRETUNG,
        date: dateOnly(date),
      },
    });
  }

  /** `user` sends indirect service by a name for the queue; returns its id. */
  async function sendIndirect(user: TestUser, date = MONDAY) {
    actAs(user);
    const result = ok(await createIndirectEventByNameAction(indirect(date)));
    if (result.status !== "QUEUED") expect.fail("the request was not queued");
    const request = await prisma.pendingVertretungRequest.findFirstOrThrow({
      where: {
        substituteUserId: user.id,
        kind: PendingRequestKind.INDIRECT,
        date: dateOnly(date),
      },
    });
    return request.id;
  }

  /** The keys of the images uploaded so far. */
  const uploadedKeys = () =>
    vi.mocked(uploadSignaturePng).mock.calls.map(([key]) => key);
  /** The keys of the images deleted so far. */
  const deletedKeys = () =>
    vi.mocked(deleteObjects).mock.calls.flatMap(([keys]) => keys);

  describe("handing over a month", () => {
    it("refuses the hand-over while one request of the month is open, and changes nothing", async () => {
      await sendVertretung(sb);
      vi.clearAllMocks();
      actAs(sb);
      const before = await databaseSnapshot();

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error: ONE_OPEN,
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("counts the open requests of both kinds", async () => {
      await sendVertretung(sb);
      await sendIndirect(sb, "2026-11-03");
      actAs(sb);

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error: openRequests(2),
      });
      expect(await prisma.monthlyReport.count()).toBe(0);
    });

    it("names the open corrections and the open requests together", async () => {
      // An entry an admin added waits for the Schulbegleiter's confirmation.
      await createEntry({ userId: sb.id, childId: child.id });
      await sendVertretung(sb);
      actAs(sb);

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error: `${ONE_CORRECTION} ${ONE_OPEN}`,
      });
      expect(await prisma.monthlyReport.count()).toBe(0);
    });

    // The example of the decision: Sam sends a Vertretung for "Lina B." on
    // 28 November, can't hand over November on 30 November while it is open,
    // and can once an admin has decided it (or Sam withdrew it). An assigned
    // request is then a signed entry in the month the teacher signs.
    it.each([
      {
        what: "an admin assigned the Vertretung",
        kind: "VERTRETUNG",
        decide: (id: string) =>
          resolveVertretungRequestAction(id, { childId: child.id }),
        entries: 1,
      },
      {
        what: "an admin declined the Vertretung",
        kind: "VERTRETUNG",
        decide: (id: string) => rejectVertretungRequestAction(id),
        entries: 0,
      },
      {
        what: "an admin assigned the indirect service",
        kind: "INDIRECT",
        decide: (id: string) =>
          resolveIndirectRequestAction(id, { childId: child.id }),
        entries: 1,
      },
      {
        what: "an admin declined the indirect service",
        kind: "INDIRECT",
        decide: (id: string) => rejectIndirectRequestAction(id),
        entries: 0,
      },
      {
        what: "the Schulbegleiter withdrew the Vertretung",
        kind: "VERTRETUNG",
        decide: (id: string) => {
          actAs(sb);
          return deleteOwnVertretungRequestAction(id);
        },
        entries: 0,
      },
    ])("hands the month over once $what", async ({ kind, decide, entries }) => {
      const id =
        kind === "VERTRETUNG"
          ? (await sendVertretung(sb, "2026-11-27")).id
          : await sendIndirect(sb, "2026-11-27");
      actAs(sb);
      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error: ONE_OPEN,
      });

      actAs(admin);
      ok(await decide(id));
      actAs(sb);
      ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

      expect(
        await prisma.monthlyReport.findMany({
          select: { userId: true, year: true, month: true },
        }),
      ).toEqual([{ userId: sb.id, year: 2026, month: 11 }]);
      const created = await prisma.event.findMany({
        select: { userId: true, date: true, signatureKey: true },
      });
      expect(created).toHaveLength(entries);
      for (const entry of created) {
        expect(entry).toMatchObject({
          userId: sb.id,
          date: dateOnly("2026-11-27"),
          signatureKey: expect.stringContaining(sb.id),
        });
      }
    });

    it("is not held up by another Schulbegleiter's request", async () => {
      await sendVertretung(other);
      await sendIndirect(other);
      actAs(sb);

      ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

      expect(await prisma.monthlyReport.count()).toBe(1);
    });

    // A name that matches the child is matched at once, but until an admin
    // has checked the match the Schulbegleiter sees the request as open, as
    // for a name that matches no child (decided 2026-12-23).
    it("is held up by a Vertretung matched at once until an admin has checked it", async () => {
      actAs(sb);
      ok(
        await createVertretungRequestAction(
          vertretung(MONDAY, `${child.firstName} ${child.lastName}`),
        ),
      );
      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({ ok: false, error: ONE_OPEN });

      actAs(admin);
      ok(await markRequestsCheckedAction({ ids: [request.id] }));
      actAs(sb);
      ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

      expect(await prisma.monthlyReport.count()).toBe(1);
    });

    // The month's first and last day count, the days just outside it don't,
    // whatever time zone the server runs in.
    describe.each(["Europe/Berlin", ...NON_BERLIN_TIME_ZONES])(
      "at the month's edges (server time zone %s)",
      (zone) => {
        runInTimeZone(zone);

        it("counts requests for 1 and 30 November", async () => {
          await sendVertretung(sb, "2026-11-01");
          await sendIndirect(sb, "2026-11-30");
          actAs(sb);

          expect(
            await submitMonthlyReportAction(await asShown(sb.id, november)),
          ).toEqual({
            ok: false,
            error: openRequests(2),
          });
          expect(await prisma.monthlyReport.count()).toBe(0);
        });

        it("is not held up by requests for 31 October and 1 December", async () => {
          await sendVertretung(sb, "2026-10-31");
          await sendIndirect(sb, "2026-12-01");
          actAs(sb);

          ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

          expect(await prisma.monthlyReport.count()).toBe(1);
        });
      },
    );

    // The check before the upload can't see what another transaction has not
    // committed yet; the check under the lock sees it once that commits.
    it("waits for a request being sent at that moment, then refuses, and keeps no image", async () => {
      actAs(sb);

      const { outcome, result } = await whileHeld(
        async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${sb.id} FOR UPDATE`;
          await tx.pendingVertretungRequest.create({
            data: {
              substituteUserId: sb.id,
              childNameText: UNKNOWN_NAME,
              date: dateOnly(MONDAY),
              startTime: "08:00",
              endTime: "12:00",
              signatureKey: `signatures/vertretung-requests/${sb.id}/held.png`,
            },
          });
        },
        async () => submitMonthlyReportAction(await asShown(sb.id, november)),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: ONE_OPEN });
      expect(await prisma.monthlyReport.count()).toBe(0);
      const [key] = uploadedKeys();
      expect(uploadedKeys()).toEqual([key]);
      expect(isNovemberKey(sb.id, key)).toBe(true);
      expect(deletedKeys()).toEqual([key]);
    });

    it("waits for a hand-over of the same month at that moment, refuses, deletes its own image and keeps that report's", async () => {
      actAs(sb);
      const reportKey = novemberKey(sb.id);

      const { outcome, result } = await whileHeld(
        async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${sb.id} FOR UPDATE`;
          await tx.monthlyReport.create({
            data: {
              userId: sb.id,
              year: 2026,
              month: 11,
              supervisorName: "Lehrkraft",
              supervisorSignatureKey: reportKey,
            },
          });
        },
        async () => submitMonthlyReportAction(await asShown(sb.id, november)),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({
        ok: false,
        error: "Monat bereits freigegeben.",
      });
      expect(
        await prisma.monthlyReport.findMany({
          select: { supervisorSignatureKey: true },
        }),
      ).toEqual([{ supervisorSignatureKey: reportKey }]);
      // Each hand-over has a key of its own: the refused one's image signs
      // nothing and goes, the report's stays.
      const [key] = uploadedKeys();
      expect(key).not.toBe(reportKey);
      expect(deletedKeys()).toEqual([key]);
    });
  });

  describe("sending a request while the month is being handed over", () => {
    it.each([
      {
        what: "a Vertretung",
        send: (): Promise<unknown> =>
          createVertretungRequestAction(vertretung()),
      },
      {
        what: "indirect service",
        send: (): Promise<unknown> =>
          createIndirectEventByNameAction(indirect()),
      },
    ])(
      "waits for the hand-over, then refuses $what by a name for the queue, and keeps no image",
      async ({ send }) => {
        actAs(sb);

        const { outcome, result } = await whileHeld(
          async (tx: Prisma.TransactionClient) => {
            await tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${sb.id} FOR UPDATE`;
            await tx.monthlyReport.create({
              data: {
                userId: sb.id,
                year: 2026,
                month: 11,
                supervisorName: "Lehrkraft",
                supervisorSignatureKey: novemberKey(sb.id),
              },
            });
          },
          send,
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual(LOCKED);
        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
        // The check before the upload couldn't see the uncommitted report;
        // the refused request's image is deleted again.
        expect(uploadedKeys()).toHaveLength(1);
        expect(deletedKeys()).toEqual(uploadedKeys());
      },
    );
  });

  // The safety net for requests sent before the hand-over waited for them:
  // the admin's assignment is refused rather than create a signed entry in a
  // month already handed over. Declining stays possible.
  describe("an admin assigning a request of a handed-over month", () => {
    /** A request sent before November was handed over. */
    async function requestBeforeHandOver(kind: PendingRequestKind) {
      const request = await prisma.pendingVertretungRequest.create({
        data: {
          kind,
          substituteUserId: sb.id,
          childNameText: UNKNOWN_NAME,
          date: dateOnly(MONDAY),
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: `signatures/vertretung-requests/${sb.id}/sent.png`,
          note: kind === PendingRequestKind.INDIRECT ? NOTE : null,
        },
      });
      await createMonthlyReport(sb.id);
      return request;
    }

    it.each([
      {
        kind: PendingRequestKind.VERTRETUNG,
        assign: (id: string) =>
          resolveVertretungRequestAction(id, { childId: child.id }),
        decline: (id: string) => rejectVertretungRequestAction(id),
      },
      {
        kind: PendingRequestKind.INDIRECT,
        assign: (id: string) =>
          resolveIndirectRequestAction(id, { childId: child.id }),
        decline: (id: string) => rejectIndirectRequestAction(id),
      },
    ])(
      "refuses to assign a $kind request and creates nothing; declining still works",
      async ({ kind, assign, decline }) => {
        const request = await requestBeforeHandOver(kind);
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await assign(request.id)).toEqual(ASSIGNED_TOO_LATE);

        expect(await databaseSnapshot()).toEqual(before);

        ok(await decline(request.id));
        expect(
          await prisma.pendingVertretungRequest.findUniqueOrThrow({
            where: { id: request.id },
          }),
        ).toMatchObject({ status: PendingVertretungStatus.REJECTED });
        expect(await prisma.event.count()).toBe(0);
      },
    );

    it("assigns when only another month, or another Schulbegleiter's November, is handed over", async () => {
      const request = await sendVertretung(sb);
      await createMonthlyReport(sb.id, { month: 10 });
      await createMonthlyReport(other.id);
      actAs(admin);

      ok(
        await resolveVertretungRequestAction(request.id, { childId: child.id }),
      );

      expect(await prisma.event.findMany()).toEqual([
        expect.objectContaining({ userId: sb.id, requestId: request.id }),
      ]);
      expect(
        (await auditRecords({ objectId: request.id })).map((r) => r.action),
      ).toEqual(["VERTRETUNG_REQUEST_CREATED", "VERTRETUNG_REQUEST_RESOLVED"]);
    });
  });
});
