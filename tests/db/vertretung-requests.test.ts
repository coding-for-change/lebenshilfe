import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import {
  PendingRequestKind,
  PendingVertretungStatus,
  Role,
} from "@/generated/prisma";
import {
  createVertretungRequestAction,
  deleteOwnVertretungAction,
  deleteOwnVertretungRequestAction,
  markRequestsCheckedAction,
  rejectIndirectRequestAction,
  rejectVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import * as vertretungRequestActions from "@/features/vertretung-requests/actions";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { resolveRequest } from "@/features/vertretung-requests/services";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import {
  deleteChildAction,
  restoreWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import { CHILD_DELETION_CONFIRMATION_PHRASE } from "@/features/children/schemas";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  asText,
  auditRecords,
  createChild,
  createEntry,
  createMonthlyReport,
  createSchedule,
  createSchoolAssistant,
  createUser,
  createVertretung,
  databaseSnapshot,
  describeDb,
  legacyMoveToAnotherPerson,
  ok,
  resetDatabase,
  shownVersion,
  shownEntries,
  yesFor,
} from "./helpers";

// Vertretung and indirect-service requests (issue #7) with their audit
// records (issue #81). The typed child name and the note are free text: they
// stay out of the audit log, which keeps the structured fields.

const MONDAY = "2026-11-02";
const MONDAY_DATE = new Date(`${MONDAY}T00:00:00.000Z`);
const NOTE = "Elterngespräch wegen Schlafproblemen";

function vertretung(childNameText: string, startTime = "08:00") {
  return {
    childNameText,
    date: MONDAY,
    startTime,
    endTime: "12:00",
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

/** A request in the database, as the forms leave it. */
async function storedRequest(
  substituteUserId: string,
  data: Partial<{
    childNameText: string;
    kind: PendingRequestKind;
    status: PendingVertretungStatus;
    note: string | null;
    matchedChildId: string | null;
    date: Date;
  }> = {},
) {
  return prisma.pendingVertretungRequest.create({
    data: {
      substituteUserId,
      childNameText: "Freitext Name",
      date: MONDAY_DATE,
      startTime: "08:00",
      endTime: "12:00",
      signatureKey: "signatures/vertretung-requests/stored.png",
      ...data,
    },
  });
}

describeDb("Vertretung and indirect-service requests", () => {
  let admin: TestUser;
  let sb: TestUser;
  let sbProfileId: string;
  let other: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;
  let childName: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
    other = (await createSchoolAssistant()).user;
    child = await createChild({ firstName: "Lina", lastName: "Beispielkind" });
    childName = `${child.firstName} ${child.lastName}`;
  });

  describe("submitting a Vertretung", () => {
    it("records an exactly matched child's Vertretung as the signed entry with its request, and plans nothing", async () => {
      // Monday blocks of the child's Stundenplan (Mon = 0).
      for (const [startTime, endTime] of [
        ["08:00", "10:00"],
        ["10:30", "13:00"],
      ]) {
        await createSchedule(child.id, { weekday: 0, startTime, endTime });
      }
      actAs(sb);

      ok(await createVertretungRequestAction(vertretung(childName)));

      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      expect(request).toMatchObject({
        substituteUserId: sb.id,
        status: PendingVertretungStatus.RESOLVED,
        matchedChildId: child.id,
      });
      expect(request.signatureKey).toMatch(
        /^signatures\/vertretung-requests\/.+\.png$/,
      );
      expect(uploadSignaturePng).toHaveBeenCalledWith(
        request.signatureKey,
        SIGNATURE,
      );
      // The entry is the Vertretung (decided 2026-12-23).
      expect(await prisma.vertretung.count()).toBe(0);
      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "WORK",
        userId: sb.id,
        childId: child.id,
        startTime: "08:00",
        endTime: "12:00",
        signatureKey: request.signatureKey,
        // The link that undoing the Vertretung follows.
        requestId: request.id,
      });

      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "VERTRETUNG_REQUEST_CREATED",
          actorUserId: sb.id,
          actorRole: "SCHOOL_ASSISTANT",
          objectType: "PendingVertretungRequest",
          objectId: request.id,
          childId: child.id,
          subjectUserId: sb.id,
          details: {
            request: {
              kind: "VERTRETUNG",
              status: "RESOLVED",
              date: MONDAY,
              startTime: "08:00",
              endTime: "12:00",
              matchedChildId: child.id,
              resolvedChildId: null,
              hasNote: false,
            },
          },
        }),
        expect.objectContaining({
          action: "ENTRY_CREATED",
          actorUserId: sb.id,
          objectType: "Event",
          objectId: entry.id,
          childId: child.id,
          subjectUserId: sb.id,
          details: expect.objectContaining({ requestId: request.id }),
        }),
      ]);
      // The typed name is free text and stays out of the log.
      expect(asText(records)).not.toContain("Beispielkind");
    });

    /** An admin confirms the one request matched on submission. */
    async function confirmMatch() {
      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      actAs(admin);
      ok(await markRequestsCheckedAction({ ids: [request.id] }));
      return request;
    }

    it("lets the Schulbegleiter record more for that child that day once an admin has checked the name, but not on another day", async () => {
      actAs(sb);
      const more = (date: string) =>
        createEventAction({
          type: "WORK",
          date,
          childIds: [child.id],
          startTime: "13:00",
          endTime: "14:00",
          signaturePngBase64: SIGNATURE,
        });
      expect(await more(MONDAY)).toMatchObject({ ok: false });

      ok(await createVertretungRequestAction(vertretung(childName)));
      // Until the check nothing shows them that the name is a child's.
      expect(await more(MONDAY)).toMatchObject({ ok: false });
      await confirmMatch();

      actAs(sb);
      ok(await more(MONDAY));
      expect(await more("2026-11-09")).toMatchObject({ ok: false });
      // Nor for someone else.
      actAs(other);
      expect(await more(MONDAY)).toMatchObject({ ok: false });
    });

    it("no longer opens the child once the Vertretung is undone", async () => {
      actAs(sb);
      ok(await createVertretungRequestAction(vertretung(childName)));
      const request = await confirmMatch();
      const access = () =>
        ChildrenFacade.assertChildrenAccessForUser(
          sb.id,
          [child.id],
          MONDAY_DATE,
        );
      await access();
      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      await expect(access()).rejects.toThrow(
        "Ein Kind ist diesem Konto nicht zugewiesen.",
      );
    });

    it("leaves an admin's planned Vertretung alone and only adds the entry", async () => {
      await createVertretung(child.id, sbProfileId, {
        date: MONDAY_DATE,
        startTime: "07:45",
        endTime: "13:00",
      });
      actAs(sb);

      ok(
        await createVertretungRequestAction({
          ...vertretung(childName),
          ...yesFor(child.id),
        }),
      );

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await prisma.vertretung.findMany()).toEqual([
        expect.objectContaining({ startTime: "07:45", endTime: "13:00" }),
      ]);
      const entry = await prisma.event.findFirstOrThrow();
      expect(entry.requestId).toBeNull();
      const records = await auditRecords();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        action: "ENTRY_CREATED",
        actorUserId: sb.id,
        objectId: entry.id,
        childId: child.id,
      });
      expect(records[0].details).not.toHaveProperty("requestId");
    });

    it("queues a name without an exact match for the admin", async () => {
      actAs(sb);

      ok(await createVertretungRequestAction(vertretung("Lina B.")));

      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      expect(request).toMatchObject({
        status: PendingVertretungStatus.PENDING,
        matchedChildId: null,
        childNameText: "Lina B.",
      });
      expect(await prisma.event.count()).toBe(0);
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "VERTRETUNG_REQUEST_CREATED",
        childId: null,
        details: { request: { status: "PENDING", matchedChildId: null } },
      });
      expect(asText(record)).not.toContain("Lina");
    });

    // #399: the Schulbegleiter's form blocks such times, and now the server
    // does too, for a matched name and for one that goes to the admin's
    // queue alike. "24:00", the end of the day, stays allowed as an end.
    it.each([
      {
        startTime: "12:00",
        endTime: "09:30",
        error: "Ende muss nach Start liegen.",
      },
      {
        startTime: "08:00",
        endTime: "08:00",
        error: "Ende muss nach Start liegen.",
      },
      { startTime: "08:00", endTime: "25:00", error: "Ungültige Endzeit." },
      { startTime: "07:75", endTime: "12:00", error: "Ungültige Startzeit." },
      { startTime: "24:00", endTime: "24:00", error: "Ungültige Startzeit." },
    ])(
      "refuses a Vertretung from $startTime to $endTime, and writes nothing (#399)",
      async ({ startTime, endTime, error }) => {
        actAs(sb);

        for (const name of [childName, "Lina B."]) {
          expect(
            await createVertretungRequestAction({
              ...vertretung(name),
              startTime,
              endTime,
            }),
          ).toEqual({ ok: false, error });
        }

        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
        expect(await prisma.vertretung.count()).toBe(0);
        expect(await prisma.event.count()).toBe(0);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );

    it("saves a Vertretung ending at 24:00, the end of the day (#399)", async () => {
      actAs(sb);

      ok(
        await createVertretungRequestAction({
          ...vertretung(childName, "20:00"),
          endTime: "24:00",
        }),
      );

      expect(
        await prisma.event.findMany({
          select: { startTime: true, endTime: true },
        }),
      ).toEqual([{ startTime: "20:00", endTime: "24:00" }]);
    });

    it("refuses an anonymous request and writes nothing", async () => {
      actAs(null);

      await expect(
        createVertretungRequestAction(vertretung(childName)),
      ).rejects.toThrow("not signed in");

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });
  });

  // #400: a name that two or more children share does not say which child is
  // meant. It is handled like a name without a match: nothing is booked on
  // any child, the request goes to the admin's queue, and the Schulbegleiter
  // gets the same answer. Since 2026-12-23 they get it for every name that is
  // not that of a child they see that day (typed-name-looks-the-same.test.ts).
  describe("a name that two children share", () => {
    let twin: Awaited<ReturnType<typeof createChild>>;
    const { PENDING } = PendingVertretungStatus;
    const { VERTRETUNG, INDIRECT } = PendingRequestKind;

    beforeEach(async () => {
      twin = await createChild({
        firstName: child.firstName,
        lastName: child.lastName,
        vorviertelstunde: true,
      });
      // A Stundenplan on Monday for both, which a match would use.
      for (const { id } of [child, twin]) {
        await createSchedule(id, {
          weekday: 0,
          startTime: "08:00",
          endTime: "12:00",
        });
      }
    });

    async function storedRequests() {
      return prisma.pendingVertretungRequest.findMany({
        select: {
          kind: true,
          childNameText: true,
          status: true,
          matchedChildId: true,
        },
        orderBy: { childNameText: "asc" },
      });
    }

    it("books a Vertretung on neither child and queues it, answering as for a name without a match", async () => {
      actAs(sb);

      const shared = await createVertretungRequestAction(vertretung(childName));
      const unknown = await createVertretungRequestAction(
        vertretung("Lina B."),
      );

      const queued = {
        ok: true,
        data: { status: "QUEUED" },
      };
      expect(shared).toEqual(queued);
      expect(unknown).toEqual(queued);
      expect(await prisma.event.count()).toBe(0);
      expect(await prisma.vertretung.count()).toBe(0);
      expect(await storedRequests()).toEqual([
        {
          kind: VERTRETUNG,
          childNameText: "Lina B.",
          status: PENDING,
          matchedChildId: null,
        },
        {
          kind: VERTRETUNG,
          childNameText: childName,
          status: PENDING,
          matchedChildId: null,
        },
      ]);
    });

    it("books indirect service on neither child and queues it, answering as for a name without a match", async () => {
      actAs(sb);

      // Also typed as "Nachname Vorname", which matches as well.
      const shared = ok(
        await createIndirectEventByNameAction(indirect("Beispielkind Lina")),
      );
      const unknown = ok(
        await createIndirectEventByNameAction(indirect("Lina B.")),
      );

      const queued = { status: "QUEUED" };
      expect(shared).toEqual(queued);
      expect(unknown).toEqual(queued);
      expect(await prisma.event.count()).toBe(0);
      expect(await storedRequests()).toEqual([
        {
          kind: INDIRECT,
          childNameText: "Beispielkind Lina",
          status: PENDING,
          matchedChildId: null,
        },
        {
          kind: INDIRECT,
          childNameText: "Lina B.",
          status: PENDING,
          matchedChildId: null,
        },
      ]);
    });

    it("offers no lookup by name: the form fills in nothing for any name", () => {
      expect(vertretungRequestActions).not.toHaveProperty(
        "lookupVertretungPrefillAction",
      );
    });

    it("still matches a name that only one child has, answering as for any other name", async () => {
      await prisma.child.update({
        where: { id: twin.id },
        data: { lastName: "Beispielkind-Neu" },
      });
      actAs(sb);

      const queued = { status: "QUEUED" };
      expect(
        ok(await createVertretungRequestAction(vertretung(childName))),
      ).toEqual(queued);
      expect(
        ok(await createIndirectEventByNameAction(indirect(childName))),
      ).toEqual(queued);

      const entries = await prisma.event.findMany({
        select: { type: true, childId: true },
        orderBy: { startTime: "asc" },
      });
      expect(entries).toEqual([
        { type: "WORK", childId: child.id },
        { type: "INDIRECT", childId: child.id },
      ]);
      expect(
        await prisma.pendingVertretungRequest.findMany({
          select: {
            kind: true,
            status: true,
            matchedChildId: true,
            awaitingAdminCheck: true,
          },
          orderBy: { startTime: "asc" },
        }),
      ).toEqual([
        {
          kind: VERTRETUNG,
          status: PendingVertretungStatus.RESOLVED,
          matchedChildId: child.id,
          awaitingAdminCheck: true,
        },
        {
          kind: INDIRECT,
          status: PendingVertretungStatus.RESOLVED,
          matchedChildId: child.id,
          awaitingAdminCheck: true,
        },
      ]);
    });

    // The entry form offers a Vertretung the admin planned by the child's
    // name. Planned for this Schulbegleiter and exactly one of the children,
    // the name stands for that child, as a name only one child has does.
    describe("with a Vertretung planned for one of them", () => {
      beforeEach(async () => {
        // The twin was created second, so it is not the first match. Its
        // Stundenplan that day runs to 14:00.
        await createSchedule(twin.id, {
          weekday: 0,
          startTime: "12:30",
          endTime: "14:00",
        });
        await createVertretung(twin.id, sbProfileId, {
          startTime: "10:00",
          endTime: "12:00",
        });
      });

      it("books the Vertretung on the planned child the Schulbegleiter confirms, keeps the plan, and queues nothing", async () => {
        actAs(sb);

        ok(
          await createVertretungRequestAction({
            ...vertretung(childName, "10:00"),
            ...yesFor(twin.id),
          }),
        );

        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
        // No note for the admins: they are no longer written (2026-12-24).
        expect(await prisma.sharedNameCheck.count()).toBe(0);
        expect(
          await prisma.vertretung.findMany({
            select: { childId: true, startTime: true, endTime: true },
          }),
        ).toEqual([{ childId: twin.id, startTime: "10:00", endTime: "12:00" }]);
        expect(
          await prisma.event.findMany({
            select: {
              type: true,
              childId: true,
              startTime: true,
              endTime: true,
            },
          }),
        ).toEqual([
          {
            type: "WORK",
            childId: twin.id,
            startTime: "10:00",
            endTime: "12:00",
          },
        ]);
      });

      // Whether another child has the name must not change what the
      // Schulbegleiter gets, so the planned child they confirm gets the entry
      // at any time (until 2026-12-23 a time outside the plan went to the
      // queue; until 2026-12-24 the admins got a note on it).
      it("books a Vertretung at a time outside the planned one on the planned child the Schulbegleiter confirms, without a note", async () => {
        actAs(sb);

        expect(
          await createVertretungRequestAction({
            ...vertretung(childName, "13:00"),
            endTime: "14:00",
            ...yesFor(twin.id),
          }),
        ).toEqual({ ok: true, data: { status: "CREATED" } });

        expect(
          await prisma.event.findMany({
            select: { childId: true, startTime: true, endTime: true },
          }),
        ).toEqual([{ childId: twin.id, startTime: "13:00", endTime: "14:00" }]);
        expect(
          await prisma.vertretung.findMany({
            select: { childId: true, startTime: true, endTime: true },
          }),
        ).toEqual([{ childId: twin.id, startTime: "10:00", endTime: "12:00" }]);
        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
        expect(await prisma.sharedNameCheck.count()).toBe(0);
      });

      it("books indirect service by the name on the planned child the Schulbegleiter confirms, a child of their day, without a note", async () => {
        actAs(sb);

        expect(
          ok(
            await createIndirectEventByNameAction({
              ...indirect(childName),
              ...yesFor(twin.id),
            }),
          ),
        ).toEqual({ status: "CREATED" });
        expect(
          await prisma.event.findMany({
            select: { type: true, childId: true },
          }),
        ).toEqual([{ type: "INDIRECT", childId: twin.id }]);
        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
        expect(await prisma.sharedNameCheck.count()).toBe(0);
      });

      it("refuses a confirmation of the other child of the name, which the Schulbegleiter doesn't see, and stores nothing", async () => {
        actAs(sb);
        const before = await databaseSnapshot();

        for (const send of [
          () =>
            createVertretungRequestAction({
              ...vertretung(childName, "10:00"),
              ...yesFor(child.id),
            }),
          () =>
            createIndirectEventByNameAction({
              ...indirect(childName),
              ...yesFor(child.id),
            }),
        ]) {
          expect(await send()).toEqual({
            ok: false,
            error:
              "Die Auswahl des Kindes passt nicht mehr. Bitte laden Sie die Seite neu und versuchen Sie es erneut.",
          });
        }

        expect(await databaseSnapshot()).toEqual(before);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      });

      it.each([
        {
          what: "planned for both children",
          plan: () => createVertretung(child.id, sbProfileId),
        },
        {
          what: "planned for the twin by another Schulbegleiter only",
          plan: async () => {
            await prisma.vertretung.deleteMany();
            const profile =
              await prisma.schoolAssistantProfile.findUniqueOrThrow({
                where: { userId: other.id },
              });
            await createVertretung(twin.id, profile.id);
          },
        },
      ])(
        "queues the Vertretung without an answer when it is $what",
        async ({ plan }) => {
          await plan();
          actAs(sb);

          ok(
            await createVertretungRequestAction(vertretung(childName, "10:00")),
          );

          expect(await prisma.event.count()).toBe(0);
          expect(await storedRequests()).toEqual([
            {
              kind: VERTRETUNG,
              childNameText: childName,
              status: PENDING,
              matchedChildId: null,
            },
          ]);
        },
      );
    });

    it("tells the admin's queues how many children each typed name matches", async () => {
      // Added after the requests were sent, so its name went to the queue.
      await createChild({ firstName: "Ben", lastName: "Einzelkind" });
      for (const [childNameText, kind] of [
        [childName, VERTRETUNG],
        ["beispielkind  LINA", VERTRETUNG],
        ["Ben Einzelkind", VERTRETUNG],
        ["Lina B.", VERTRETUNG],
        [childName, INDIRECT],
        ["Lina B.", INDIRECT],
      ] as const) {
        await storedRequest(sb.id, {
          childNameText,
          kind,
          note: kind === INDIRECT ? NOTE : null,
        });
      }
      const counts = (
        requests: {
          childNameText: string | null;
          matchingChildCount: number | null;
        }[],
      ) =>
        Object.fromEntries(
          requests.map((r) => [r.childNameText, r.matchingChildCount]),
        );

      expect(
        counts(await VertretungRequestsFacade.listQueue(VERTRETUNG)),
      ).toEqual({
        [childName]: 2,
        "beispielkind  LINA": 2,
        "Ben Einzelkind": 1,
        "Lina B.": 0,
      });
      expect(
        counts(await VertretungRequestsFacade.listQueue(INDIRECT)),
      ).toEqual({ [childName]: 2, "Lina B.": 0 });
    });
  });

  // The month lock (#380) covers every Vertretung and indirect-service
  // submission, as it covers the Schulbegleiter's own entries: each becomes
  // their own signed entry, at once or once an admin assigns the child. The
  // month is checked before the signature is uploaded.
  describe("submitting into a month handed over to the teacher", () => {
    const LOCKED = {
      ok: false,
      error:
        "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.",
    };

    it.each([
      {
        what: "a Vertretung for a known child",
        setup: async () => {},
        submit: () => createVertretungRequestAction(vertretung(childName)),
      },
      {
        what: "a Vertretung an admin already planned",
        setup: async () => {
          await createVertretung(child.id, sbProfileId);
        },
        submit: () => createVertretungRequestAction(vertretung(childName)),
      },
      {
        what: "a Vertretung by a name for the admin's queue",
        setup: async () => {},
        submit: () => createVertretungRequestAction(vertretung("Lina B.")),
      },
      {
        what: "indirect service by a name for the admin's queue",
        setup: async () => {},
        submit: () => createIndirectEventByNameAction(indirect("Lina B.")),
      },
      {
        what: "indirect service for a known child",
        setup: async () => {},
        submit: () => createIndirectEventByNameAction(indirect(childName)),
      },
    ])(
      "refuses $what, and stores and uploads nothing",
      async ({ setup, submit }) => {
        await setup();
        // November 2026, the month of MONDAY.
        await createMonthlyReport(sb.id);
        actAs(sb);
        const before = await databaseSnapshot();

        expect(await submit()).toEqual(LOCKED);

        expect(await databaseSnapshot()).toEqual(before);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );

    it("takes every submission when only another month, or another Schulbegleiter's November, is handed over", async () => {
      await createMonthlyReport(sb.id, { month: 10 });
      await createMonthlyReport(sb.id, { year: 2025 });
      await createMonthlyReport(other.id);
      actAs(sb);

      ok(await createVertretungRequestAction(vertretung(childName)));
      ok(await createVertretungRequestAction(vertretung("Lina B.")));
      expect(
        ok(await createIndirectEventByNameAction(indirect("Lina B."))),
      ).toMatchObject({ status: "QUEUED" });

      const requests = await prisma.pendingVertretungRequest.findMany();
      expect(requests.map((r) => `${r.kind} ${r.status}`).sort()).toEqual([
        "INDIRECT PENDING",
        "VERTRETUNG PENDING",
        "VERTRETUNG RESOLVED",
      ]);
      expect(uploadSignaturePng).toHaveBeenCalledTimes(3);
    });
  });

  describe("an admin deciding a Vertretung", () => {
    it("creates the signed entry and leaves a planned Vertretung as it is", async () => {
      await createSchedule(child.id, {
        weekday: 0,
        startTime: "08:30",
        endTime: "12:30",
      });
      await createVertretung(child.id, sbProfileId, {
        date: MONDAY_DATE,
        startTime: "08:00",
        endTime: "09:00",
      });
      const request = await storedRequest(sb.id);
      actAs(admin);

      ok(
        await resolveVertretungRequestAction(request.id, { childId: child.id }),
      );

      expect(await prisma.vertretung.findMany()).toEqual([
        expect.objectContaining({ startTime: "08:00", endTime: "09:00" }),
      ]);
      expect(
        await prisma.pendingVertretungRequest.findUniqueOrThrow({
          where: { id: request.id },
        }),
      ).toMatchObject({
        status: PendingVertretungStatus.RESOLVED,
        resolvedChildId: child.id,
        resolvedByUserId: admin.id,
      });
      // The entry carries the request's signature and is linked to the
      // request: undoing the Vertretung finds it by that link.
      expect(await prisma.event.findMany()).toEqual([
        expect.objectContaining({
          userId: sb.id,
          childId: child.id,
          signatureKey: request.signatureKey,
          requestId: request.id,
          deleted: false,
        }),
      ]);
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "VERTRETUNG_REQUEST_RESOLVED",
        "ENTRY_CREATED",
      ]);
    });

    // #463: an indirect-service request is assigned with its own action.
    // Through this one it would become a work entry with Vertretung blocks,
    // and lose its note.
    it("refuses to assign an indirect-service request as a Vertretung, and changes nothing", async () => {
      const request = await storedRequest(sb.id, {
        kind: PendingRequestKind.INDIRECT,
        note: NOTE,
      });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await resolveVertretungRequestAction(request.id, { childId: child.id }),
      ).toEqual({ ok: false, error: "Antrag ist keine Vertretung." });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses a Schulbegleiter and leaves the request open", async () => {
      const request = await storedRequest(sb.id);
      actAs(sb);

      await expect(
        resolveVertretungRequestAction(request.id, { childId: child.id }),
      ).rejects.toThrow("not an admin");
      await expect(rejectVertretungRequestAction(request.id)).rejects.toThrow(
        "not an admin",
      );

      expect(
        await prisma.pendingVertretungRequest.findUniqueOrThrow({
          where: { id: request.id },
        }),
      ).toMatchObject({ status: PendingVertretungStatus.PENDING });
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });

    it("lets only one of two simultaneous decisions through", async () => {
      const request = await storedRequest(sb.id);
      actAs(admin);

      const results = await Promise.all([
        resolveVertretungRequestAction(request.id, { childId: child.id }),
        resolveVertretungRequestAction(request.id, { childId: child.id }),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toEqual({
        ok: false,
        error: "Dieser Antrag wurde bereits bearbeitet.",
      });
      expect(await prisma.event.count()).toBe(1);
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "VERTRETUNG_REQUEST_RESOLVED",
        "ENTRY_CREATED",
      ]);
    });

    it("claims only an open request, so a late second decision writes nothing", async () => {
      const request = await storedRequest(sb.id, {
        status: PendingVertretungStatus.REJECTED,
      });

      await expect(
        resolveRequest(request.id, child.id, {
          userId: admin.id,
          role: "ADMIN",
        }),
      ).rejects.toThrow("Dieser Antrag wurde bereits bearbeitet.");

      expect(
        await prisma.pendingVertretungRequest.findUniqueOrThrow({
          where: { id: request.id },
        }),
      ).toMatchObject({ status: "REJECTED", resolvedChildId: null });
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("withdrawing an open request", () => {
    it("deletes the Schulbegleiter's own open request and records it", async () => {
      const request = await storedRequest(sb.id, { note: NOTE });
      actAs(sb);

      ok(await deleteOwnVertretungRequestAction(request.id));

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "VERTRETUNG_REQUEST_WITHDRAWN",
        actorUserId: sb.id,
        objectId: request.id,
        subjectUserId: sb.id,
        details: { request: { status: "PENDING", hasNote: true } },
      });
      expect(asText(record)).not.toMatch(/Freitext|Schlafproblemen/);
    });

    it("records an indirect request as such", async () => {
      const request = await storedRequest(sb.id, {
        kind: PendingRequestKind.INDIRECT,
        note: NOTE,
      });
      actAs(sb);

      ok(await deleteOwnVertretungRequestAction(request.id));

      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "INDIRECT_REQUEST_WITHDRAWN",
        details: { request: { kind: "INDIRECT" } },
      });
    });

    it("refuses someone else's request, also for an admin", async () => {
      const request = await storedRequest(sb.id);

      for (const user of [other, admin]) {
        actAs(user);
        expect(await deleteOwnVertretungRequestAction(request.id)).toEqual({
          ok: false,
          error: "Keine Berechtigung.",
        });
      }

      expect(await prisma.pendingVertretungRequest.count()).toBe(1);
      expect(await auditRecords()).toEqual([]);
    });

    it("refuses a decided or missing request, and anonymous callers", async () => {
      const decided = await storedRequest(sb.id, {
        status: PendingVertretungStatus.RESOLVED,
      });
      actAs(sb);

      expect(await deleteOwnVertretungRequestAction(decided.id)).toEqual({
        ok: false,
        error: "Nur offene Anträge können gelöscht werden.",
      });
      expect(await deleteOwnVertretungRequestAction("no-such-request")).toEqual(
        { ok: false, error: "Antrag nicht gefunden." },
      );
      actAs(null);
      await expect(
        deleteOwnVertretungRequestAction(decided.id),
      ).rejects.toThrow("not signed in");

      expect(await prisma.pendingVertretungRequest.count()).toBe(1);
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("undoing an own Vertretung", () => {
    async function submittedVertretung() {
      actAs(sb);
      ok(await createVertretungRequestAction(vertretung(childName)));
      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      const entry = await prisma.event.findFirstOrThrow();
      const before = await auditRecords();
      return { request, entry, lastRecordId: before.at(-1)!.id };
    }

    /**
     * An admin corrects the given version of the entry (which soft-deletes a
     * signed version and creates a new one pointing at it), and unless told
     * otherwise the Schulbegleiter confirms the correction, which signs it.
     * Returns the new version.
     */
    async function correction(
      version: { id: string },
      startTime: string,
      { confirm = true } = {},
    ) {
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(version.id, {
          version: await shownVersion(version.id),
          startTime,
        }),
      );
      const corrected = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: version.id, deleted: false },
      });
      if (confirm) {
        actAs(sb);
        ok(
          await confirmWorkEventsAction({
            entries: await shownEntries([corrected.id]),
            signaturePngBase64: SIGNATURE,
          }),
        );
      }
      return prisma.event.findUniqueOrThrow({ where: { id: corrected.id } });
    }

    it("withdraws the entry as a soft delete, removes the request, and records both", async () => {
      const { request, entry, lastRecordId } = await submittedVertretung();
      // An admin's plan for the same day is not the Schulbegleiter's to undo.
      await createVertretung(child.id, sbProfileId, { date: MONDAY });

      ok(await deleteOwnVertretungAction(request.id));

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ deleted: true });
      expect(await prisma.vertretung.count()).toBe(1);
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      const records = await auditRecords({ id: { gt: lastRecordId } });
      expect(records).toEqual([
        expect.objectContaining({
          action: "ENTRY_DELETED",
          actorUserId: sb.id,
          objectId: entry.id,
          childId: child.id,
          details: expect.objectContaining({
            mode: "soft",
            reason: "vertretung-withdrawn",
            requestId: request.id,
          }),
        }),
        expect.objectContaining({
          action: "VERTRETUNG_REQUEST_WITHDRAWN",
          actorUserId: sb.id,
          objectId: request.id,
          childId: child.id,
        }),
      ]);
      expect(asText(records)).not.toContain("Beispielkind");
    });

    it("keeps the Schulbegleiter's other entries for the same child and day", async () => {
      const { request, entry } = await submittedVertretung();
      // A second signed entry of the same Schulbegleiter for the same child on
      // the same day, and an entry an admin added for them.
      const ownAfternoon = await createEntry({
        userId: sb.id,
        childId: child.id,
        startTime: "13:00",
        endTime: "15:00",
        signatureKey: "signatures/events/afternoon.png",
      });
      const addedByAdmin = await createEntry({
        userId: sb.id,
        childId: child.id,
        startTime: "15:00",
        endTime: "16:00",
        signatureKey: null,
      });
      const lastRecordId = (await auditRecords()).at(-1)!.id;

      ok(await deleteOwnVertretungAction(request.id));

      const deleted = async (id: string) =>
        (await prisma.event.findUniqueOrThrow({ where: { id } })).deleted;
      expect(await deleted(entry.id)).toBe(true);
      expect(await deleted(ownAfternoon.id)).toBe(false);
      expect(await deleted(addedByAdmin.id)).toBe(false);
      const withdrawn = await auditRecords({
        id: { gt: lastRecordId },
        action: "ENTRY_DELETED",
      });
      expect(withdrawn.map((r) => r.objectId)).toEqual([entry.id]);
    });

    it("withdraws only work entries, also among those linked to the request", async () => {
      const { request, entry } = await submittedVertretung();
      // No flow links an entry of another type to a Vertretung request (an
      // indirect-service request's entry carries that request's id); should
      // one ever be linked, the undo still leaves it alone.
      const indirect = await createEntry({
        userId: sb.id,
        childId: child.id,
        type: "INDIRECT",
        startTime: "13:00",
        endTime: "14:00",
        signatureKey: "signatures/events/indirect.png",
        requestId: request.id,
      });

      ok(await deleteOwnVertretungAction(request.id));

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ deleted: true });
      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: indirect.id } }),
      ).toMatchObject({ deleted: false });
    });

    it("also withdraws an admin's correction of the Vertretung entry", async () => {
      const { request, entry } = await submittedVertretung();
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(entry.id, {
          version: await shownVersion(entry.id),
          startTime: "09:00",
        }),
      );
      const correction = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: entry.id },
      });
      expect(correction).toMatchObject({ deleted: false, signatureKey: null });
      const lastRecordId = (await auditRecords()).at(-1)!.id;

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: correction.id } }),
      ).toMatchObject({ deleted: true });
      const withdrawn = await auditRecords({
        id: { gt: lastRecordId },
        action: "ENTRY_DELETED",
      });
      expect(withdrawn).toEqual([
        expect.objectContaining({
          actorUserId: sb.id,
          objectId: correction.id,
          details: expect.objectContaining({
            reason: "vertretung-withdrawn",
            requestId: request.id,
          }),
        }),
      ]);
    });

    it.each([2, 3])(
      "follows %i confirmed corrections to the newest version and withdraws it",
      async (corrections) => {
        const { request, entry } = await submittedVertretung();
        const versions = [entry];
        for (let i = 1; i <= corrections; i++) {
          const startTime = `${String(8 + i).padStart(2, "0")}:00`;
          versions.push(await correction(versions.at(-1)!, startTime));
        }
        const newest = versions.at(-1)!;
        // The newest version is the live, signed one that the export bills.
        expect(newest).toMatchObject({
          deleted: false,
          signatureKey: expect.stringContaining("confirm-"),
        });
        const lastRecordId = (await auditRecords()).at(-1)!.id;

        actAs(sb);
        ok(await deleteOwnVertretungAction(request.id));

        expect(
          await prisma.event.findMany({
            where: { id: { in: versions.map((v) => v.id) } },
            select: { deleted: true },
          }),
        ).toEqual(versions.map(() => ({ deleted: true })));
        const withdrawn = await auditRecords({
          id: { gt: lastRecordId },
          action: "ENTRY_DELETED",
        });
        expect(withdrawn).toEqual([
          expect.objectContaining({
            actorUserId: sb.id,
            objectId: newest.id,
            details: expect.objectContaining({
              reason: "vertretung-withdrawn",
              requestId: request.id,
            }),
          }),
        ]);
      },
    );

    it("withdraws the entry of a Vertretung an admin assigned to a child", async () => {
      const request = await storedRequest(sb.id);
      actAs(admin);
      ok(
        await resolveVertretungRequestAction(request.id, { childId: child.id }),
      );
      const entry = await prisma.event.findFirstOrThrow();
      const lastRecordId = (await auditRecords()).at(-1)!.id;

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ deleted: true });
      expect(await prisma.vertretung.count()).toBe(0);
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await auditRecords({ id: { gt: lastRecordId } })).toEqual([
        expect.objectContaining({
          action: "ENTRY_DELETED",
          objectId: entry.id,
          details: expect.objectContaining({
            reason: "vertretung-withdrawn",
            requestId: request.id,
          }),
        }),
        expect.objectContaining({
          action: "VERTRETUNG_REQUEST_WITHDRAWN",
          objectId: request.id,
        }),
      ]);
    });

    it("withdraws a second correction the Schulbegleiter has not confirmed yet", async () => {
      const { request, entry } = await submittedVertretung();
      const confirmed = await correction(entry, "09:00");
      const pending = await correction(confirmed, "10:00", { confirm: false });
      expect(pending).toMatchObject({ deleted: false, signatureKey: null });

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: pending.id } }),
      ).toMatchObject({ deleted: true });
    });

    it("withdraws the newest version after an admin undid a correction and corrected again", async () => {
      const { request, entry } = await submittedVertretung();
      const first = await correction(entry, "09:00", { confirm: false });
      // Restoring the original removes the first correction; the admin then
      // corrects the original a second time, so it has two corrections.
      actAs(admin);
      ok(await restoreWorkEventAsAdminAction(entry.id));
      // The restored original comes back unsigned (#380). Only once the
      // Schulbegleiter confirms it is the admin's next change a correction
      // again, rather than an edit of the unsigned entry.
      actAs(sb);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([entry.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );
      const second = await correction(entry, "10:00");
      const third = await correction(second, "11:00");

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      for (const version of [entry, first, second, third]) {
        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: version.id } }),
        ).toMatchObject({ deleted: true });
      }
    });

    // A restore removes the signature (#380), so no version carries the
    // request's signatureKey any more; the link to the request stays.
    it("withdraws an original an admin restored after correcting it", async () => {
      const { request, entry } = await submittedVertretung();
      await correction(entry, "09:00", { confirm: false });
      actAs(admin);
      ok(await restoreWorkEventAsAdminAction(entry.id));

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ deleted: true });
    });

    it("keeps every version of the entry linked to the request", async () => {
      const { request, entry } = await submittedVertretung();
      const version = (id: string) =>
        prisma.event.findUniqueOrThrow({ where: { id } });

      // A correction of the signed entry is a new row: it copies the link.
      const first = await correction(entry, "09:00", { confirm: false });
      expect(first).toMatchObject({
        replacesEventId: entry.id,
        requestId: request.id,
      });
      // A restore brings the original back in place, without its signature.
      actAs(admin);
      ok(await restoreWorkEventAsAdminAction(entry.id));
      expect(await version(entry.id)).toMatchObject({
        deleted: false,
        signatureKey: null,
        requestId: request.id,
      });
      // The Schulbegleiter's confirmation signs it in place.
      actAs(sb);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([entry.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );
      expect(await version(entry.id)).toMatchObject({
        signatureKey: expect.stringContaining("confirm-"),
        requestId: request.id,
      });
      // The next correction is a new row again, and an admin's edit of that
      // unsigned correction changes it in place.
      const second = await correction(entry, "10:00", { confirm: false });
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(second.id, {
          version: await shownVersion(second.id),
          startTime: "10:30",
        }),
      );
      expect(await version(second.id)).toMatchObject({
        replacesEventId: entry.id,
        startTime: "10:30",
        requestId: request.id,
      });
    });

    it("withdraws every version after a correction, a restore and a confirmation, and the export bills nothing for that day", async () => {
      const { request, entry } = await submittedVertretung();
      const first = await correction(entry, "09:00", { confirm: false });
      actAs(admin);
      ok(await restoreWorkEventAsAdminAction(entry.id));
      actAs(sb);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([entry.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );
      // Another signed entry for the child, on the next day.
      await createEntry({
        userId: sb.id,
        childId: child.id,
        date: new Date("2026-11-03T00:00:00.000Z"),
        startTime: "08:00",
        endTime: "10:00",
        signatureKey: "signatures/events/tuesday.png",
      });
      // The hours the cost-bearer export (CSV) bills for the Vertretung's day,
      // and for the month.
      const billed = async () => {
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
        expect(files).toHaveLength(1);
        const rows = Buffer.from(files[0].base64, "base64")
          .toString("utf-8")
          .split("\r\n")
          .map((line) => line.split(";"));
        const day = rows.find((cells) => cells[1] === "02.11.26")!;
        const total = rows.find((cells) => cells[2] === "Gesamt:")!;
        return { day: day[3], month: total[3] };
      };
      expect(await billed()).toEqual({ day: "4,00", month: "6,00" });

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      for (const { id } of [entry, first]) {
        expect(
          await prisma.event.findUniqueOrThrow({ where: { id } }),
        ).toMatchObject({ deleted: true });
      }
      expect(await prisma.vertretung.count()).toBe(0);
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await billed()).toEqual({ day: "", month: "2,00" });
    });

    it("withdraws the entry of an assigned Vertretung after the child was deleted", async () => {
      const request = await storedRequest(sb.id);
      actAs(admin);
      ok(
        await resolveVertretungRequestAction(request.id, { childId: child.id }),
      );
      const entry = await prisma.event.findFirstOrThrow();
      ok(
        await deleteChildAction(child.id, {
          confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
        }),
      );
      // Deleting the child clears it on the request (an assigned request
      // carries it in resolvedChildId; matchedChildId was never set) and on
      // the entry, so the undo can only find the entry by its link.
      expect(
        await prisma.pendingVertretungRequest.findUniqueOrThrow({
          where: { id: request.id },
        }),
      ).toMatchObject({ resolvedChildId: null });
      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ childId: null, requestId: request.id, deleted: false });

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ childId: null, deleted: true });
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
    });

    it("leaves another Schulbegleiter's entries alone, even a correction of the Vertretung entry moved to them", async () => {
      const { request, entry } = await submittedVertretung();
      // In the afternoon: the moved entry may not overlap it (#412).
      const othersEntry = await createEntry({
        userId: other.id,
        childId: child.id,
        startTime: "13:00",
        endTime: "15:00",
        signatureKey: "signatures/events/other.png",
      });
      // An admin moved the Vertretung entry to the other Schulbegleiter
      // (refused since 2026-12-21; old data still has it), who confirms it.
      // The correction is still linked to the request, so only the filter on
      // the Schulbegleiter keeps it out.
      const moved = await legacyMoveToAnotherPerson(entry.id, other.id, admin);
      expect(moved).toMatchObject({
        replacesEventId: entry.id,
        requestId: request.id,
      });
      actAs(other);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([moved.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );

      actAs(sb);
      ok(await deleteOwnVertretungAction(request.id));

      for (const id of [othersEntry.id, moved.id]) {
        expect(
          await prisma.event.findUniqueOrThrow({ where: { id } }),
        ).toMatchObject({ userId: other.id, deleted: false });
      }
    });

    it("removes a matched request that has no entry, without withdrawing anything", async () => {
      const request = await storedRequest(sb.id, {
        matchedChildId: child.id,
        status: PendingVertretungStatus.RESOLVED,
      });
      const unrelated = await createEntry({
        userId: sb.id,
        childId: child.id,
        signatureKey: "signatures/events/unrelated.png",
      });
      actAs(sb);

      ok(await deleteOwnVertretungAction(request.id));

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: unrelated.id } }),
      ).toMatchObject({ deleted: false });
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "VERTRETUNG_REQUEST_WITHDRAWN",
      ]);
    });

    it("records no entry when the Schulbegleiter already withdrew it", async () => {
      const { request, entry } = await submittedVertretung();
      ok(await deleteEventAction(entry.id));
      const lastRecordId = (await auditRecords()).at(-1)!.id;

      ok(await deleteOwnVertretungAction(request.id));

      expect(
        (await auditRecords({ id: { gt: lastRecordId } })).map((r) => r.action),
      ).toEqual(["VERTRETUNG_REQUEST_WITHDRAWN"]);
      expect(await prisma.vertretung.count()).toBe(0);
    });

    it("only deletes the request when no child was matched", async () => {
      const request = await storedRequest(sb.id);
      actAs(sb);

      ok(await deleteOwnVertretungAction(request.id));

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "VERTRETUNG_REQUEST_WITHDRAWN",
      ]);
    });

    it("refuses someone else's Vertretung and leaves everything in place", async () => {
      const { request, entry, lastRecordId } = await submittedVertretung();

      for (const user of [other, admin]) {
        actAs(user);
        expect(await deleteOwnVertretungAction(request.id)).toEqual({
          ok: false,
          error: "Keine Berechtigung.",
        });
      }
      actAs(sb);
      expect(await deleteOwnVertretungAction("no-such-request")).toEqual({
        ok: false,
        error: "Antrag nicht gefunden.",
      });
      actAs(null);
      await expect(deleteOwnVertretungAction(request.id)).rejects.toThrow(
        "not signed in",
      );

      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ deleted: false });
      expect(await prisma.pendingVertretungRequest.count()).toBe(1);
      expect(await auditRecords({ id: { gt: lastRecordId } })).toEqual([]);
    });

    describe("in a month handed over to the teacher", () => {
      /** The Schulbegleiter hands the month over: it is locked from then on. */
      async function handOver(userId: string, month: number, year = 2026) {
        await prisma.monthlyReport.create({
          data: {
            userId,
            year,
            month,
            supervisorName: "Lehrkraft",
            supervisorSignatureKey: `signatures/monthly/${year}-${month}.png`,
          },
        });
      }

      const NOVEMBER_LOCKED =
        "Die Vertretung kann nicht mehr gelöscht werden: Der November 2026 wurde bereits an die Lehrkraft übergeben und ist gesperrt. Bitte wenden Sie sich an die Verwaltung.";

      /** An admin moves the Vertretung entry to 1 December. */
      async function movedToDecember(entry: { id: string }) {
        actAs(admin);
        ok(
          await updateWorkEventAsAdminAction(entry.id, {
            version: await shownVersion(entry.id),
            date: "2026-12-01",
          }),
        );
        return prisma.event.findFirstOrThrow({
          where: { replacesEventId: entry.id },
        });
      }

      it("refuses the undo and changes nothing", async () => {
        const { request, entry, lastRecordId } = await submittedVertretung();
        await handOver(sb.id, 11);

        expect(await deleteOwnVertretungAction(request.id)).toEqual({
          ok: false,
          error: NOVEMBER_LOCKED,
        });

        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
        ).toMatchObject({ deleted: false });
        expect(await prisma.pendingVertretungRequest.count()).toBe(1);
        expect(await auditRecords({ id: { gt: lastRecordId } })).toEqual([]);
      });

      it("refuses the undo when an admin moved the entry into a handed-over month", async () => {
        const { request, entry } = await submittedVertretung();
        const moved = await movedToDecember(entry);
        // November, the Vertretung's own month, is still open.
        await handOver(sb.id, 12);
        actAs(sb);

        expect(await deleteOwnVertretungAction(request.id)).toEqual({
          ok: false,
          error: expect.stringContaining(
            "Der Dezember 2026 wurde bereits an die Lehrkraft übergeben",
          ),
        });

        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: moved.id } }),
        ).toMatchObject({ deleted: false });
        expect(await prisma.pendingVertretungRequest.count()).toBe(1);
      });

      it("refuses the undo when the Vertretung's own month is handed over, even with its entry moved out of it", async () => {
        const { request, entry } = await submittedVertretung();
        const moved = await movedToDecember(entry);
        // The November original was already replaced by the correction, so
        // the undo would withdraw nothing in November, but it would remove
        // the Vertretung's request for the November day.
        await handOver(sb.id, 11);
        const lastRecordId = (await auditRecords()).at(-1)!.id;
        actAs(sb);

        expect(await deleteOwnVertretungAction(request.id)).toEqual({
          ok: false,
          error: NOVEMBER_LOCKED,
        });

        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: moved.id } }),
        ).toMatchObject({ deleted: false });
        expect(await prisma.pendingVertretungRequest.count()).toBe(1);
        expect(await auditRecords({ id: { gt: lastRecordId } })).toEqual([]);
      });

      it("refuses the undo when the Vertretung's own month is handed over after the Schulbegleiter withdrew its entry", async () => {
        const { request, entry } = await submittedVertretung();
        ok(await deleteEventAction(entry.id));
        await handOver(sb.id, 11);
        const lastRecordId = (await auditRecords()).at(-1)!.id;

        expect(await deleteOwnVertretungAction(request.id)).toEqual({
          ok: false,
          error: NOVEMBER_LOCKED,
        });

        expect(await prisma.pendingVertretungRequest.count()).toBe(1);
        expect(await auditRecords({ id: { gt: lastRecordId } })).toEqual([]);
      });

      it("goes ahead when only the same month of another year is handed over", async () => {
        const { request, entry } = await submittedVertretung();
        await handOver(sb.id, 11, 2025);

        ok(await deleteOwnVertretungAction(request.id));

        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
        ).toMatchObject({ deleted: true });
        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      });

      it("goes ahead when only another Schulbegleiter handed the month over", async () => {
        const { request, entry } = await submittedVertretung();
        await handOver(other.id, 11);

        ok(await deleteOwnVertretungAction(request.id));

        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
        ).toMatchObject({ deleted: true });
      });
    });
  });

  describe("an admin assigning an indirect-service request", () => {
    it("creates the indirect entry with the request's note and signature, and records both without the note", async () => {
      const request = await storedRequest(sb.id, {
        kind: PendingRequestKind.INDIRECT,
        note: NOTE,
      });
      actAs(admin);

      ok(await resolveIndirectRequestAction(request.id, { childId: child.id }));

      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "INDIRECT",
        userId: sb.id,
        childId: child.id,
        note: NOTE,
        signatureKey: request.signatureKey,
        requestId: request.id,
        date: MONDAY_DATE,
      });
      expect(
        await prisma.pendingVertretungRequest.findUniqueOrThrow({
          where: { id: request.id },
        }),
      ).toMatchObject({ status: "RESOLVED", resolvedByUserId: admin.id });
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "INDIRECT_REQUEST_RESOLVED",
          actorUserId: admin.id,
          actorRole: "ADMIN",
          objectId: request.id,
          childId: child.id,
          subjectUserId: sb.id,
          details: {
            request: expect.objectContaining({
              kind: "INDIRECT",
              status: "RESOLVED",
              resolvedChildId: child.id,
              hasNote: true,
            }),
          },
        }),
        expect.objectContaining({
          action: "ENTRY_CREATED",
          actorUserId: admin.id,
          objectId: entry.id,
          subjectUserId: sb.id,
          details: expect.objectContaining({
            requestId: request.id,
            entry: expect.objectContaining({ type: "INDIRECT", hasNote: true }),
          }),
        }),
      ]);
      expect(asText(records)).not.toMatch(/Schlafproblemen|Freitext/);
    });

    it("refuses requests it cannot assign", async () => {
      const vertretungRequest = await storedRequest(sb.id);
      const decided = await storedRequest(sb.id, {
        kind: PendingRequestKind.INDIRECT,
        status: PendingVertretungStatus.REJECTED,
        note: NOTE,
      });
      const withoutNote = await storedRequest(sb.id, {
        kind: PendingRequestKind.INDIRECT,
        note: null,
      });
      actAs(admin);

      const resolve = (id: string) =>
        resolveIndirectRequestAction(id, { childId: child.id });
      expect(await resolve(vertretungRequest.id)).toEqual({
        ok: false,
        error: "Antrag ist keine indirekte Leistung.",
      });
      expect(await resolve(decided.id)).toEqual({
        ok: false,
        error: "Dieser Antrag wurde bereits bearbeitet.",
      });
      expect(await resolve(withoutNote.id)).toEqual({
        ok: false,
        error: "Antrag enthält keine Notiz.",
      });
      expect(await resolve("no-such-request")).toEqual({
        ok: false,
        error: "Antrag nicht gefunden.",
      });
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });

    it("refuses a Schulbegleiter and anonymous callers", async () => {
      const request = await storedRequest(sb.id, {
        kind: PendingRequestKind.INDIRECT,
        note: NOTE,
      });

      actAs(sb);
      await expect(
        resolveIndirectRequestAction(request.id, { childId: child.id }),
      ).rejects.toThrow("not an admin");
      actAs(null);
      await expect(
        resolveIndirectRequestAction(request.id, { childId: child.id }),
      ).rejects.toThrow("not signed in");

      expect(await prisma.event.count()).toBe(0);
      expect(
        await prisma.pendingVertretungRequest.findUniqueOrThrow({
          where: { id: request.id },
        }),
      ).toMatchObject({ status: "PENDING" });
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("the request lists of the pages", () => {
    // The admin's Handlungsbedarf page lists every open request, the
    // Schulbegleiter's home page their own requests in the shown range.
    const FROM = new Date("2026-11-02T00:00:00.000Z");
    const TO = new Date("2026-11-09T00:00:00.000Z");
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    let ids: Record<string, string>;

    beforeEach(async () => {
      const { VERTRETUNG, INDIRECT } = PendingRequestKind;
      const { PENDING, RESOLVED, REJECTED } = PendingVertretungStatus;
      // Stored in no particular date order, so the lists sort by date.
      const rows: [string, string, PendingRequestKind, string, string][] = [
        ["open, Friday", sb.id, VERTRETUNG, PENDING, "2026-11-06"],
        ["assigned", sb.id, VERTRETUNG, RESOLVED, "2026-11-03"],
        ["rejected", sb.id, VERTRETUNG, REJECTED, "2026-11-04"],
        ["open, first day", sb.id, VERTRETUNG, PENDING, "2026-11-02"],
        ["open, day before", sb.id, VERTRETUNG, PENDING, "2026-11-01"],
        ["open, day after", sb.id, VERTRETUNG, PENDING, "2026-11-09"],
        ["indirect open", sb.id, INDIRECT, PENDING, "2026-11-05"],
        ["indirect assigned", sb.id, INDIRECT, RESOLVED, "2026-11-05"],
        ["indirect rejected", sb.id, INDIRECT, REJECTED, "2026-11-04"],
        ["indirect day after", sb.id, INDIRECT, PENDING, "2026-11-09"],
        ["other's open", other.id, VERTRETUNG, PENDING, "2026-11-03"],
        ["other's indirect", other.id, INDIRECT, PENDING, "2026-11-03"],
      ];
      ids = {};
      for (const [label, userId, kind, status, date] of rows) {
        const request = await storedRequest(userId, {
          kind,
          status: status as PendingVertretungStatus,
          note: kind === INDIRECT ? NOTE : null,
          date: day(date),
        });
        ids[label] = request.id;
      }
    });

    const labelsOf = (requests: { id: string }[]) =>
      requests.map(
        (r) => Object.entries(ids).find(([, id]) => id === r.id)?.[0],
      );

    it("gives the admin every open Vertretung request, by date, with the name of who sent it", async () => {
      const requests = await VertretungRequestsFacade.listQueue("VERTRETUNG");

      expect(labelsOf(requests)).toEqual([
        "open, day before",
        "open, first day",
        "other's open",
        "open, Friday",
        "open, day after",
      ]);
      expect(requests[0]).toMatchObject({
        state: "open",
        date: "2026-11-01",
        substituteUserName: sb.name,
        child: null,
      });
    });

    it("gives the admin every open indirect-service request, by date", async () => {
      expect(
        labelsOf(await VertretungRequestsFacade.listQueue("INDIRECT")),
      ).toEqual(["other's indirect", "indirect open", "indirect day after"]);
    });

    it("gives a Schulbegleiter their own open and assigned Vertretung requests from the first day up to the day after", async () => {
      expect(
        labelsOf(await VertretungRequestsFacade.listForUser(sb.id, FROM, TO)),
      ).toEqual(["open, first day", "assigned", "open, Friday"]);
    });

    it("gives a Schulbegleiter only their own open indirect-service requests in the range", async () => {
      expect(
        labelsOf(
          await VertretungRequestsFacade.listIndirectForUser(sb.id, FROM, TO),
        ),
      ).toEqual(["indirect open"]);
    });
  });

  describe("who may decide a request", () => {
    const decisions = [
      {
        what: "assigning a Vertretung request",
        kind: PendingRequestKind.VERTRETUNG,
        decide: (id: string, childId: string) =>
          resolveVertretungRequestAction(id, { childId }),
        status: PendingVertretungStatus.RESOLVED,
        action: "VERTRETUNG_REQUEST_RESOLVED",
      },
      {
        what: "rejecting a Vertretung request",
        kind: PendingRequestKind.VERTRETUNG,
        decide: (id: string) => rejectVertretungRequestAction(id),
        status: PendingVertretungStatus.REJECTED,
        action: "VERTRETUNG_REQUEST_REJECTED",
      },
      {
        what: "rejecting an indirect-service request",
        kind: PendingRequestKind.INDIRECT,
        decide: (id: string) => rejectIndirectRequestAction(id),
        status: PendingVertretungStatus.REJECTED,
        action: "INDIRECT_REQUEST_REJECTED",
      },
    ];

    describe.each(decisions)("$what", ({ kind, decide, status, action }) => {
      const open = () =>
        storedRequest(sb.id, {
          kind,
          note: kind === PendingRequestKind.INDIRECT ? NOTE : null,
        });

      it.each([Role.ADMIN, Role.OWNER])(
        "is done by an %s, and recorded",
        async (role) => {
          const caller = await createUser(role);
          const request = await open();
          actAs(caller);

          ok(await decide(request.id, child.id));

          const decided =
            await prisma.pendingVertretungRequest.findUniqueOrThrow({
              where: { id: request.id },
            });
          expect(decided).toMatchObject({
            status,
            resolvedByUserId: caller.id,
          });
          expect(decided.resolvedAt).toBeInstanceOf(Date);
          expect(await auditRecords({ objectId: request.id })).toEqual([
            expect.objectContaining({
              action,
              actorUserId: caller.id,
              actorRole: role,
              subjectUserId: sb.id,
            }),
          ]);
        },
      );

      it.each([
        ["an anonymous caller", () => null, "not signed in"],
        ["a Schulbegleiter", () => sb, "not an admin"],
      ])(
        "is refused for %s, and nothing changes",
        async (_, caller, message) => {
          const request = await open();
          actAs(caller());
          const before = await databaseSnapshot();

          await expect(decide(request.id, child.id)).rejects.toThrow(message);

          expect(await databaseSnapshot()).toEqual(before);
        },
      );

      it("is refused for a decided or missing request, and nothing changes", async () => {
        const decided = await storedRequest(sb.id, {
          kind,
          status: PendingVertretungStatus.REJECTED,
          note: kind === PendingRequestKind.INDIRECT ? NOTE : null,
        });
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await decide(decided.id, child.id)).toEqual({
          ok: false,
          error: "Dieser Antrag wurde bereits bearbeitet.",
        });
        expect(await decide("no-such-request", child.id)).toEqual({
          ok: false,
          error: "Antrag nicht gefunden.",
        });

        expect(await databaseSnapshot()).toEqual(before);
      });
    });
  });
});
