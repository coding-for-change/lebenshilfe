import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import {
  PendingRequestKind,
  PendingVertretungStatus,
  Prisma,
} from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import { createVertretungRequestAction } from "@/features/vertretung-requests/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createPool,
  createSchoolAssistant,
  createVertretung,
  dateOnly,
  describeDb,
  resetDatabase,
  shownEntries,
  signedEntry,
  asShown,
  yesFor,
} from "./helpers";

// A Schulbegleiter signs: the app uploads the signature image, then saves the
// signed row in a transaction. When that save fails, the image is deleted
// again only if we refused the save ourselves (a UserError), since then
// nothing was saved. Any other error, a transaction timeout (P2028) say, can
// come after the row was saved: the COMMIT was already on its way, or the
// connection was lost during it. Then the image is the saved row's proof for
// billing, so it is kept (src/lib/signature-cleanup.ts, decided 2026-12-22).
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

/** What Prisma throws when a transaction outlives its time limit. */
function transactionTimeout() {
  return new Prisma.PrismaClientKnownRequestError(
    "Transaction API error: Transaction already closed: A commit cannot be executed on an expired transaction.",
    { code: "P2028", clientVersion: "6" },
  );
}

type Transaction = (
  fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
  options?: unknown,
) => Promise<unknown>;

/**
 * Every transaction commits, and then reports a timeout, as when the time
 * limit runs out while the COMMIT is already on its way.
 */
function commitThenTimeOut() {
  const real = prisma.$transaction.bind(prisma) as unknown as Transaction;
  return vi.spyOn(prisma, "$transaction").mockImplementation((async (
    fn: Parameters<Transaction>[0],
    options?: unknown,
  ) => {
    await real(fn, options);
    throw transactionTimeout();
  }) as never);
}

/**
 * The monthly report's insert is reported as timed out inside the
 * transaction, which then rolls back, but the database runs it all the same,
 * on its own after the rollback. Prisma 7.10's transaction timeout can do
 * that to a statement already sent; in general, an error from inside the
 * transaction does not prove that nothing was saved.
 */
function reportInsertFailsButIsSaved() {
  const real = prisma.$transaction.bind(prisma) as unknown as Transaction;
  return vi.spyOn(prisma, "$transaction").mockImplementation((async (
    fn: Parameters<Transaction>[0],
    options?: unknown,
  ) => {
    let saveAfterRollback: (() => Promise<unknown>) | undefined;
    try {
      return await real(async (tx) => {
        vi.spyOn(tx.monthlyReport, "create").mockImplementationOnce(((
          args: Prisma.MonthlyReportCreateArgs,
        ) => {
          saveAfterRollback = () => prisma.monthlyReport.create(args);
          return Promise.reject(transactionTimeout());
        }) as never);
        return fn(tx);
      }, options);
    } catch (error) {
      await saveAfterRollback?.();
      throw error;
    }
  }) as never);
}

/** The keys of the images uploaded so far. */
const uploadedKeys = () =>
  vi.mocked(uploadSignaturePng).mock.calls.map(([key]) => key);
/** The keys of the images deleted so far. */
const deletedKeys = () =>
  vi.mocked(deleteObjects).mock.calls.flatMap(([keys]) => keys);

/** How many rows point at the image, in every column that can. */
async function rowsSignedWith(key: string) {
  const [events, requests, reports] = await Promise.all([
    prisma.event.count({ where: { signatureKey: key } }),
    prisma.pendingVertretungRequest.count({ where: { signatureKey: key } }),
    prisma.monthlyReport.count({ where: { supervisorSignatureKey: key } }),
  ]);
  return { events, requests, reports };
}

describeDb(
  "a failed signed save keeps the signature image unless we refused it",
  () => {
    let sb: TestUser;
    let profileId: string;
    let child: Awaited<ReturnType<typeof createChild>>;
    let childName: string;
    let logged: ReturnType<typeof vi.spyOn>;

    beforeEach(async () => {
      await resetDatabase();
      vi.clearAllMocks();
      ({
        user: sb,
        profile: { id: profileId },
      } = await createSchoolAssistant());
      child = await createChild({
        firstName: "Lina",
        lastName: "Beispielkind",
      });
      childName = `${child.firstName} ${child.lastName}`;
      await assign(child.id, profileId, 0);
      logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const work = () =>
      createEventAction({
        type: "WORK",
        date: MONDAY,
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      });

    // Every way a Schulbegleiter's signature is stored, with the rows it
    // signs when the save goes through.
    const flows: {
      what: string;
      objectType: string;
      setUp?: () => Promise<unknown>;
      sign: () => Promise<unknown>;
      signs: { events: number; requests: number; reports: number };
    }[] = [
      {
        what: "a work entry",
        objectType: "Event",
        sign: work,
        signs: { events: 1, requests: 0, reports: 0 },
      },
      {
        what: "indirect service",
        objectType: "Event",
        sign: () =>
          createEventAction({
            type: "INDIRECT",
            date: MONDAY,
            childIds: [child.id],
            startTime: "13:00",
            endTime: "14:00",
            note: NOTE,
            signaturePngBase64: SIGNATURE,
          }),
        signs: { events: 1, requests: 0, reports: 0 },
      },
      {
        what: "an own sick day",
        objectType: "Event",
        sign: () =>
          createEventAction({
            type: "SICK",
            date: MONDAY,
            childIds: [],
            signaturePngBase64: SIGNATURE,
          }),
        signs: { events: 1, requests: 0, reports: 0 },
      },
      {
        what: "pool work",
        objectType: "Event",
        setUp: () => createPool({ profileIds: [profileId] }),
        sign: () =>
          createPoolWorkEventAction({
            date: MONDAY,
            startTime: "08:00",
            endTime: "12:00",
            signaturePngBase64: SIGNATURE,
          }),
        signs: { events: 1, requests: 0, reports: 0 },
      },
      {
        what: "a confirmation of two entries an admin made",
        objectType: "Event",
        sign: async () => {
          const first = await createEntry({ userId: sb.id, childId: child.id });
          const second = await createEntry({
            userId: sb.id,
            childId: child.id,
            startTime: "13:00",
            endTime: "14:00",
          });
          return confirmWorkEventsAction({
            entries: await shownEntries([first.id, second.id]),
            signaturePngBase64: SIGNATURE,
          });
        },
        signs: { events: 2, requests: 0, reports: 0 },
      },
      {
        what: "a Vertretung an admin planned",
        objectType: "Event",
        setUp: () => createVertretung(child.id, profileId),
        sign: () =>
          createVertretungRequestAction({
            childNameText: childName,
            date: MONDAY,
            startTime: "08:00",
            endTime: "12:00",
            signaturePngBase64: SIGNATURE,
            ...yesFor(child.id),
          }),
        signs: { events: 1, requests: 0, reports: 0 },
      },
      {
        what: "a Vertretung for a child named exactly",
        objectType: "Event",
        // Not the Schulbegleiter's own child on that day: it becomes a
        // Vertretung, with its request.
        setUp: () => prisma.childAssignment.deleteMany(),
        sign: () =>
          createVertretungRequestAction({
            childNameText: childName,
            date: MONDAY,
            startTime: "08:00",
            endTime: "12:00",
            signaturePngBase64: SIGNATURE,
          }),
        signs: { events: 1, requests: 1, reports: 0 },
      },
      {
        what: "a Vertretung for the admins' queue",
        objectType: "PendingVertretungRequest",
        sign: () =>
          createVertretungRequestAction({
            childNameText: UNKNOWN_NAME,
            date: MONDAY,
            startTime: "08:00",
            endTime: "12:00",
            signaturePngBase64: SIGNATURE,
          }),
        signs: { events: 0, requests: 1, reports: 0 },
      },
      {
        what: "indirect service for the admins' queue",
        objectType: "PendingVertretungRequest",
        sign: () =>
          createIndirectEventByNameAction({
            childNameText: UNKNOWN_NAME,
            date: MONDAY,
            startTime: "13:00",
            endTime: "14:00",
            note: NOTE,
            signaturePngBase64: SIGNATURE,
          }),
        signs: { events: 0, requests: 1, reports: 0 },
      },
      {
        what: "the month's hand-over",
        objectType: "MonthlyReport",
        sign: async () =>
          submitMonthlyReportAction(await asShown(sb.id, november)),
        signs: { events: 0, requests: 0, reports: 1 },
      },
    ];

    describe.each(flows)("$what", ({ objectType, setUp, sign, signs }) => {
      it("keeps the image when the save is committed and then reported as timed out, and passes the error on", async () => {
        await setUp?.();
        actAs(sb);
        commitThenTimeOut();

        await expect(sign()).rejects.toMatchObject({ code: "P2028" });

        const [key] = uploadedKeys();
        expect(uploadedKeys()).toEqual([key]);
        // Saved, and signed with the image that is still there.
        expect(await rowsSignedWith(key)).toEqual(signs);
        expect(deletedKeys()).toEqual([]);
        // Logged by kind and code, without the key or the person.
        expect(logged.mock.calls).toEqual([
          [
            {
              objectType,
              errorName: "PrismaClientKnownRequestError",
              errorCode: "P2028",
            },
            "[signature] a signed write failed; its image is kept, since the row may have been saved",
          ],
        ]);
        expect(JSON.stringify(logged.mock.calls)).not.toContain(sb.id);
      });
    });

    describe("the month's hand-over", () => {
      it("keeps the image when the report's insert fails inside the transaction but is saved all the same", async () => {
        actAs(sb);
        reportInsertFailsButIsSaved();

        await expect(
          submitMonthlyReportAction(await asShown(sb.id, november)),
        ).rejects.toMatchObject({ code: "P2028" });

        const [key] = uploadedKeys();
        expect(
          await prisma.monthlyReport.findMany({
            select: { userId: true, supervisorSignatureKey: true },
          }),
        ).toEqual([{ userId: sb.id, supervisorSignatureKey: key }]);
        expect(deletedKeys()).toEqual([]);
      });

      it("two hand-overs at once: the refused one deletes only its own image, and the report keeps the image it was signed with", async () => {
        // Both pass the check before the upload, and both upload before
        // either takes the lock.
        let release!: () => void;
        const bothUploaded = new Promise<void>(
          (resolve) => (release = resolve),
        );
        let uploads = 0;
        const uploadAndWait = async (key: string) => {
          if (++uploads === 2) release();
          await bothUploaded;
          return key;
        };
        vi.mocked(uploadSignaturePng)
          .mockImplementationOnce(uploadAndWait)
          .mockImplementationOnce(uploadAndWait);
        actAs(sb);

        const shown = await asShown(sb.id, november);
        const results = await Promise.all([
          submitMonthlyReportAction(shown),
          submitMonthlyReportAction(shown),
        ]);

        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(results.filter((r) => !r.ok)).toEqual([
          { ok: false, error: "Monat bereits freigegeben." },
        ]);
        const uploaded = uploadedKeys();
        expect(new Set(uploaded).size).toBe(2);
        const [report] = await prisma.monthlyReport.findMany();
        // The report points at an image of its own, which stays; the other
        // one is deleted.
        expect(uploaded).toContain(report.supervisorSignatureKey);
        expect(deletedKeys()).toEqual(
          uploaded.filter((key) => key !== report.supervisorSignatureKey),
        );
      });

      it("deletes the image of a refused hand-over after the transaction, with the Schulbegleiter's lock released, and saves nothing", async () => {
        // A request for the month arrives while the image uploads: the check
        // under the lock refuses the hand-over.
        vi.mocked(uploadSignaturePng).mockImplementationOnce(async (key) => {
          await prisma.pendingVertretungRequest.create({
            data: {
              kind: PendingRequestKind.VERTRETUNG,
              substituteUserId: sb.id,
              childNameText: UNKNOWN_NAME,
              date: dateOnly(MONDAY),
              startTime: "08:00",
              endTime: "12:00",
              signatureKey: `signatures/vertretung-requests/${sb.id}/queued.png`,
              status: PendingVertretungStatus.PENDING,
            },
          });
          return key;
        });
        // Whether the hand-over still holds the lock on the Schulbegleiter's
        // row while the image is deleted.
        let lockedWhileDeleting: boolean | undefined;
        vi.mocked(deleteObjects).mockImplementationOnce(async (keys) => {
          try {
            await prisma.$queryRaw`SELECT id FROM \`user\` WHERE id = ${sb.id} FOR UPDATE NOWAIT`;
            lockedWhileDeleting = false;
          } catch {
            lockedWhileDeleting = true;
          }
          return { deleted: keys.length, failed: [] };
        });
        actAs(sb);

        expect(
          await submitMonthlyReportAction(await asShown(sb.id, november)),
        ).toEqual({
          ok: false,
          error:
            "Für diesen Monat ist noch 1 Antrag offen, den die Verwaltung zuordnen muss. Bitte warten Sie, bis er zugeordnet ist.",
        });

        const [key] = uploadedKeys();
        expect(deletedKeys()).toEqual([key]);
        expect(lockedWhileDeleting).toBe(false);
        expect(await prisma.monthlyReport.count()).toBe(0);
        expect(
          await auditRecords({ action: "MONTHLY_REPORT_SUBMITTED" }),
        ).toEqual([]);
        expect(logged).not.toHaveBeenCalled();
      });
    });

    describe("a work entry", () => {
      it("deletes the image when the check in the transaction refuses it, and saves nothing", async () => {
        // The same time is saved from another device while the image uploads.
        let other: { id: string } | undefined;
        vi.mocked(uploadSignaturePng).mockImplementationOnce(async (key) => {
          other = await signedEntry({ userId: sb.id, childId: child.id });
          return key;
        });
        actAs(sb);

        expect(await work()).toEqual({
          ok: false,
          error:
            "Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (08:00–12:00).",
        });

        const [key] = uploadedKeys();
        expect(deletedKeys()).toEqual([key]);
        expect(
          (await prisma.event.findMany({ select: { id: true } })).map(
            (e) => e.id,
          ),
        ).toEqual([other?.id]);
        expect(await rowsSignedWith(key)).toEqual({
          events: 0,
          requests: 0,
          reports: 0,
        });
        expect(await auditRecords()).toEqual([]);
        expect(logged).not.toHaveBeenCalled();
      });
    });
  },
);
