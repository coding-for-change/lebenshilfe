import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import {
  PendingRequestKind,
  PendingVertretungStatus,
  Role,
  type Prisma,
} from "@/generated/prisma";
import {
  createEventAction,
  createIndirectEventByNameAction,
} from "@/features/timesheet/actions";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import {
  createVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import {
  createWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";

// One Schulbegleiter, one child, one time (#412, decided 2026-12-19): a
// second entry of the same Schulbegleiter for the same child at an
// overlapping time is refused, on every way an entry is made or brought
// back, with the existing entry's time in the message. Two Schulbegleiter
// with one child at the same time stay allowed (#423 flags them), and so does
// one Schulbegleiter with two children. The check runs under the child's
// lock, like every other write of a child's entries.
// Generated test data only: every name is made up.

const MONDAY = "2026-11-02";
const MONDAY_DATE = new Date(`${MONDAY}T00:00:00.000Z`);
const CHILD_NAME = "Mia Beispielkind";
const NOTE = "Elterngespräch vorbereitet";
/** The decided message, to the Schulbegleiter. */
const TAKEN =
  "Für diese Zeit hast du bei diesem Kind bereits einen Eintrag (08:00–12:00).";
/** The same, to an admin, who is not the Schulbegleiter. */
const takenForAdmin = (span: string) =>
  `Für diese Zeit hat die Schulbegleitung bei diesem Kind bereits einen Eintrag (${span}).`;
/** How long a call may take before it counts as waiting for a lock. */
const WAIT_MS = 1000;

describeDb("one Schulbegleiter, one child, one time (#412)", () => {
  let admin: TestUser;
  let sb: TestUser;
  let other: TestUser;
  let mia: string;
  let lea: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    const second = await createSchoolAssistant();
    other = second.user;
    mia = (await createChild({ firstName: "Mia", lastName: "Beispielkind" }))
      .id;
    lea = (await createChild({ firstName: "Lea", lastName: "Muster" })).id;
    // Mondays: the Schulbegleiter has Mia and Lea; the other one has Mia too.
    await assign(mia, assistant.profile.id, 0);
    await assign(lea, assistant.profile.id, 0);
    await assign(mia, second.profile.id, 0);
  });

  function work(overrides: Partial<CreateEventInput> = {}): CreateEventInput {
    return {
      type: "WORK",
      date: MONDAY,
      childIds: [mia],
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
      ...overrides,
    };
  }

  /** The live entries, as who, for which child, when. */
  async function liveEntries() {
    const rows = await prisma.event.findMany({
      where: { deleted: false },
      orderBy: [{ startTime: "asc" }, { createdAt: "asc" }],
    });
    return rows.map((e) => [
      e.userId === sb.id ? "sb" : e.userId === other.id ? "other" : e.userId,
      e.childId === mia ? "mia" : e.childId === lea ? "lea" : e.childId,
      e.type,
      `${e.startTime}–${e.endTime}`,
    ]);
  }

  /**
   * Runs `hold` in a transaction and keeps it open, with its locks, while
   * `act` runs on another connection. Tells whether `act` waited for it, then
   * commits and returns what `act` returned.
   */
  async function whileHeld<T>(
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
    act: () => Promise<T>,
  ) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await hold(tx);
        held();
        await released;
      },
      { timeout: 30_000 },
    );
    await holding;

    const acting = act();
    let outcome: "done" | "waiting";
    try {
      outcome = await Promise.race([
        acting.then(() => "done" as const),
        new Promise<"waiting">((resolve) =>
          setTimeout(() => resolve("waiting"), WAIT_MS),
        ),
      ]);
    } finally {
      release();
      await holder;
    }
    return { outcome, result: await acting };
  }

  describe("the Schulbegleiter's form", () => {
    it.each([
      { what: "the same time again", overrides: {} },
      {
        what: "a time inside it",
        overrides: { startTime: "09:00", endTime: "10:00" },
      },
      {
        what: "a time reaching into it",
        overrides: { startTime: "11:30", endTime: "13:00" },
      },
      {
        what: "a time around it",
        overrides: { startTime: "07:00", endTime: "13:00" },
      },
      {
        what: "indirect service during it",
        overrides: {
          type: "INDIRECT" as const,
          startTime: "10:00",
          endTime: "11:00",
          note: NOTE,
        },
      },
    ])(
      "refuses $what, names the entry that has the time, and stores nothing",
      async ({ overrides }) => {
        actAs(sb);
        ok(await createEventAction(work()));
        vi.mocked(uploadSignaturePng).mockClear();

        expect(await createEventAction(work(overrides))).toEqual({
          ok: false,
          error: TAKEN,
        });

        expect(await liveEntries()).toEqual([
          ["sb", "mia", "WORK", "08:00–12:00"],
        ]);
        // Refused before the signature is stored.
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );

    it("saves a time that only touches it, the same time for another child, and another Schulbegleiter at the same time", async () => {
      actAs(sb);
      ok(await createEventAction(work()));
      ok(
        await createEventAction(work({ startTime: "12:00", endTime: "13:00" })),
      );
      // One Schulbegleiter with two children at once: once for each child.
      ok(await createEventAction(work({ childIds: [lea] })));
      // Two Schulbegleiter with one child at once stay allowed (#423).
      actAs(other);
      ok(await createEventAction(work()));

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "WORK", "08:00–12:00"],
        ["sb", "lea", "WORK", "08:00–12:00"],
        ["other", "mia", "WORK", "08:00–12:00"],
        ["sb", "mia", "WORK", "12:00–13:00"],
      ]);
    });

    it("refuses work for two children when one of them already has the time, and stores neither", async () => {
      actAs(sb);
      ok(await createEventAction(work()));

      expect(
        await createEventAction(
          work({ childIds: [lea, mia], startTime: "10:00", endTime: "11:00" }),
        ),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "WORK", "08:00–12:00"],
      ]);
    });

    it("refuses indirect service entered by the child's name at a covered time", async () => {
      actAs(sb);
      ok(await createEventAction(work()));

      expect(
        await createIndirectEventByNameAction({
          childNameText: CHILD_NAME,
          date: MONDAY,
          startTime: "09:00",
          endTime: "09:30",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await liveEntries()).toHaveLength(1);
    });

    it("saves only one of two identical entries sent at the same moment", async () => {
      actAs(sb);

      const answers = await Promise.all([
        createEventAction(work()),
        createEventAction(work()),
      ]);

      expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
      expect(answers.filter((answer) => !answer.ok)).toEqual([
        { ok: false, error: TAKEN },
      ]);
      expect(await liveEntries()).toHaveLength(1);
    });

    it("waits for the child's lock before it checks, and then sees the entry saved meanwhile", async () => {
      actAs(sb);

      // Another write holds Mia's lock and saves 08:00–12:00 in it.
      const { outcome, result } = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM child WHERE id = ${mia} FOR UPDATE`;
          await tx.event.create({
            data: {
              userId: sb.id,
              childId: mia,
              type: "WORK",
              date: MONDAY_DATE,
              startTime: "08:00",
              endTime: "12:00",
              signatureKey: `signatures/events/${sb.id}/held.png`,
            },
          });
        },
        () => createEventAction(work({ startTime: "09:00", endTime: "10:00" })),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: TAKEN });
      expect(await liveEntries()).toHaveLength(1);
    });
  });

  describe("a Vertretung", () => {
    it("refuses a Vertretung over the Schulbegleiter's own entry for the child, and writes nothing", async () => {
      actAs(sb);
      ok(await createEventAction(work()));
      vi.mocked(uploadSignaturePng).mockClear();

      expect(
        await createVertretungRequestAction({
          childNameText: CHILD_NAME,
          date: MONDAY,
          startTime: "11:00",
          endTime: "13:00",
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await prisma.childVertretung.count()).toBe(0);
      expect(await liveEntries()).toHaveLength(1);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("refuses it also when an admin already planned the Vertretung", async () => {
      const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { userId: sb.id },
      });
      await prisma.childVertretung.create({
        data: {
          childId: lea,
          substituteProfileId: profile.id,
          date: MONDAY_DATE,
          startTime: "08:00",
          endTime: "12:00",
        },
      });
      await signedEntry({ userId: sb.id, childId: lea });
      actAs(sb);

      expect(
        await createVertretungRequestAction({
          childNameText: "Lea Muster",
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await liveEntries()).toHaveLength(1);
    });
  });

  describe("an admin", () => {
    it("refuses an entry, a correction or a restore over the Schulbegleiter's entry, and changes nothing", async () => {
      await signedEntry({ userId: sb.id, childId: mia });
      const afternoon = await signedEntry({
        userId: sb.id,
        childId: mia,
        startTime: "13:00",
        endTime: "15:00",
      });
      const withdrawn = await signedEntry({
        userId: sb.id,
        childId: mia,
        startTime: "09:00",
        endTime: "10:00",
        deleted: true,
      });
      actAs(admin);
      const before = await prisma.event.findMany({ orderBy: { id: "asc" } });

      expect(
        await createWorkEventAsAdminAction({
          childId: mia,
          userId: sb.id,
          date: MONDAY,
          startTime: "11:00",
          endTime: "12:30",
        }),
      ).toEqual({ ok: false, error: takenForAdmin("08:00–12:00") });
      expect(
        await updateWorkEventAsAdminAction(afternoon.id, {
          startTime: "11:00",
        }),
      ).toEqual({ ok: false, error: takenForAdmin("08:00–12:00") });
      expect(await restoreWorkEventAsAdminAction(withdrawn.id)).toEqual({
        ok: false,
        error: takenForAdmin("08:00–12:00"),
      });

      expect(await prisma.event.findMany({ orderBy: { id: "asc" } })).toEqual(
        before,
      );
    });

    it("corrects an entry over its own time, and books another Schulbegleiter at the same time", async () => {
      const entry = await signedEntry({ userId: sb.id, childId: mia });
      actAs(admin);

      // The correction replaces the entry, so it doesn't collide with it.
      ok(await updateWorkEventAsAdminAction(entry.id, { endTime: "13:00" }));
      ok(
        await createWorkEventAsAdminAction({
          childId: mia,
          userId: other.id,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        }),
      );

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "WORK", "08:00–13:00"],
        ["other", "mia", "WORK", "08:00–12:00"],
      ]);
    });

    it("refuses a correction that moves the entry onto another Schulbegleiter's covered time", async () => {
      const entry = await signedEntry({ userId: sb.id, childId: mia });
      await signedEntry({
        userId: other.id,
        childId: mia,
        startTime: "10:00",
        endTime: "11:00",
      });
      actAs(admin);

      expect(
        await updateWorkEventAsAdminAction(entry.id, { userId: other.id }),
      ).toEqual({ ok: false, error: takenForAdmin("10:00–11:00") });
    });

    it.each([
      {
        kind: PendingRequestKind.VERTRETUNG,
        resolve: resolveVertretungRequestAction,
      },
      {
        kind: PendingRequestKind.INDIRECT,
        resolve: resolveIndirectRequestAction,
      },
    ])(
      "refuses to assign a request ($kind) to the child at a covered time, and leaves it open",
      async ({ kind, resolve }) => {
        await signedEntry({
          userId: sb.id,
          childId: mia,
          startTime: "10:00",
          endTime: "11:00",
        });
        const request = await prisma.pendingVertretungRequest.create({
          data: {
            kind,
            substituteUserId: sb.id,
            childNameText: "M. Beispielkind",
            date: MONDAY_DATE,
            startTime: "08:00",
            endTime: "12:00",
            note: kind === PendingRequestKind.INDIRECT ? NOTE : null,
            signatureKey: `signatures/requests/${sb.id}/stored.png`,
          },
        });
        actAs(admin);

        expect(await resolve(request.id, { childId: mia })).toEqual({
          ok: false,
          error: takenForAdmin("10:00–11:00"),
        });

        expect(
          await prisma.pendingVertretungRequest.findUniqueOrThrow({
            where: { id: request.id },
          }),
        ).toMatchObject({
          status: PendingVertretungStatus.PENDING,
          resolvedChildId: null,
        });
        expect(await prisma.childVertretung.count()).toBe(0);
        expect(await liveEntries()).toHaveLength(1);
      },
    );
  });
});
