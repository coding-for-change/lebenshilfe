import { readFileSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { EventType, PendingRequestKind } from "@/generated/prisma/client";
import type { TestUser } from "../session";
import {
  createChild,
  createEntry,
  createSchoolAssistant,
  databaseSnapshot,
  describeDb,
  resetDatabase,
} from "./helpers";

// The backfill of the migration that added Event.requestId: it links the
// entries that exist before the migration to the request they were created
// from. The test database already has the column (the migration ran while it
// was empty); this runs the migration's backfill statements, read from the
// migration file, against sample rows.

const MIGRATION =
  "prisma/migrations/20261218190000_event_request_link/migration.sql";

/** The UPDATE statements of the migration, without its comments. */
function backfillStatements(): string[] {
  return readFileSync(MIGRATION, "utf8")
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => /^UPDATE\b/i.test(statement));
}

async function runBackfill() {
  for (const statement of backfillStatements()) {
    await prisma.$executeRawUnsafe(statement);
  }
}

/** Every entry's link, by the name the test gave the entry. */
async function links(entries: Record<string, { id: string }>) {
  const rows = await prisma.event.findMany({
    select: { id: true, requestId: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row.requestId]));
  return Object.fromEntries(
    Object.entries(entries).map(([name, { id }]) => [name, byId.get(id)]),
  );
}

/** Everything in the database except the links. */
async function everythingButLinks() {
  const tables = await databaseSnapshot();
  // The entries are compared without their links.
  delete tables.event;
  const entries = await prisma.event.findMany({
    omit: { requestId: true },
    orderBy: { id: "asc" },
  });
  return { tables, entries };
}

describeDb("backfill of the entry-to-request link", () => {
  let sb: TestUser;
  let other: TestUser;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    sb = (await createSchoolAssistant()).user;
    other = (await createSchoolAssistant()).user;
    childId = (await createChild()).id;
  });

  async function request(kind: PendingRequestKind, key: string) {
    return prisma.pendingVertretungRequest.create({
      data: {
        kind,
        substituteUserId: sb.id,
        childNameText: "Freitext Name",
        date: new Date("2026-11-02T00:00:00.000Z"),
        startTime: "08:00",
        endTime: "12:00",
        signatureKey: key,
        status: "RESOLVED",
        resolvedChildId: childId,
        note: kind === PendingRequestKind.INDIRECT ? "Notiz" : null,
      },
    });
  }

  /** An entry as it was before the migration: without a link. */
  function entry(
    data: Partial<Parameters<typeof createEntry>[0]> & {
      signatureKey: string | null;
    },
  ) {
    return createEntry({ userId: sb.id, childId, ...data });
  }

  it("reads the two backfill statements from the migration", () => {
    expect(backfillStatements()).toHaveLength(2);
  });

  it("links each request's entry and every later version of it, and nothing else", async () => {
    const vertretung = await request(
      PendingRequestKind.VERTRETUNG,
      "signatures/vertretung-requests/a.png",
    );
    const indirect = await request(
      PendingRequestKind.INDIRECT,
      "signatures/indirect-requests/b.png",
    );
    const moved = await request(
      PendingRequestKind.VERTRETUNG,
      "signatures/vertretung-requests/c.png",
    );

    // The Vertretung's entry, corrected, the correction confirmed and
    // corrected again (the newest version is not confirmed yet).
    const original = await entry({
      signatureKey: vertretung.signatureKey,
      deleted: true,
    });
    const confirmed = await entry({
      signatureKey: "signatures/events/confirm-1.png",
      replacesEventId: original.id,
      deleted: true,
    });
    const newest = await entry({
      signatureKey: null,
      replacesEventId: confirmed.id,
    });
    // An admin's decision on an indirect-service request.
    const indirectEntry = await entry({
      type: EventType.INDIRECT,
      signatureKey: indirect.signatureKey,
      note: "Notiz",
    });
    // A Vertretung entry an admin corrected and moved to another
    // Schulbegleiter, who confirmed it.
    const movedOriginal = await entry({
      signatureKey: moved.signatureKey,
      deleted: true,
    });
    const movedCorrection = await entry({
      userId: other.id,
      signatureKey: "signatures/events/confirm-2.png",
      replacesEventId: movedOriginal.id,
    });
    // Not from a request: another own entry for the same child and day and
    // its correction, an entry an admin added, another Schulbegleiter's entry
    // that happens to carry a request's signature, and a sick day.
    const ownEntry = await entry({
      signatureKey: "signatures/events/own.png",
      deleted: true,
    });
    const ownCorrection = await entry({
      signatureKey: null,
      replacesEventId: ownEntry.id,
    });
    const addedByAdmin = await entry({ signatureKey: null });
    const othersEntry = await entry({
      userId: other.id,
      signatureKey: vertretung.signatureKey,
    });
    const sickDay = await entry({
      type: EventType.SICK,
      childId: null,
      startTime: null,
      endTime: null,
      signatureKey: "signatures/events/sick.png",
    });
    const entries = {
      original,
      confirmed,
      newest,
      indirectEntry,
      movedOriginal,
      movedCorrection,
      ownEntry,
      ownCorrection,
      addedByAdmin,
      othersEntry,
      sickDay,
    };
    const before = await everythingButLinks();

    await runBackfill();

    const expected = {
      original: vertretung.id,
      confirmed: vertretung.id,
      newest: vertretung.id,
      indirectEntry: indirect.id,
      movedOriginal: moved.id,
      movedCorrection: moved.id,
      ownEntry: null,
      ownCorrection: null,
      addedByAdmin: null,
      othersEntry: null,
      sickDay: null,
    };
    expect(await links(entries)).toEqual(expected);
    // It writes nothing but the links.
    expect(await everythingButLinks()).toEqual(before);

    // Running it again changes nothing.
    await runBackfill();
    expect(await links(entries)).toEqual(expected);
    expect(await everythingButLinks()).toEqual(before);
  });

  it("links an entry an admin restored before the migration by the signature the restore took off", async () => {
    const vertretung = await request(
      PendingRequestKind.VERTRETUNG,
      "signatures/vertretung-requests/a.png",
    );
    const second = await request(
      PendingRequestKind.VERTRETUNG,
      "signatures/vertretung-requests/b.png",
    );
    // A restore (restoreWorkEventAsAdmin, #380) makes the entry active again
    // without its signature, which it keeps in previousSignatureKey. Here the
    // Schulbegleiter withdrew the Vertretung's entry, an admin restored it,
    // the Schulbegleiter confirmed it (a new signature; previousSignatureKey
    // stays), and an admin corrected it.
    const restored = await entry({
      signatureKey: "signatures/events/confirm-1.png",
      previousSignatureKey: vertretung.signatureKey,
      deleted: true,
    });
    const correction = await entry({
      signatureKey: null,
      replacesEventId: restored.id,
    });
    // Another Vertretung's entry, restored and not confirmed yet.
    const unconfirmed = await entry({
      signatureKey: null,
      previousSignatureKey: second.signatureKey,
    });
    // Not from this Schulbegleiter's request: another Schulbegleiter's
    // restored entry that happens to carry the request's signature, and an
    // own restored entry with an ordinary entry's signature.
    const othersRestored = await entry({
      userId: other.id,
      signatureKey: null,
      previousSignatureKey: vertretung.signatureKey,
    });
    const ownRestored = await entry({
      signatureKey: null,
      previousSignatureKey: "signatures/events/own.png",
    });

    await runBackfill();

    expect(
      await links({
        restored,
        correction,
        unconfirmed,
        othersRestored,
        ownRestored,
      }),
    ).toEqual({
      restored: vertretung.id,
      correction: vertretung.id,
      unconfirmed: second.id,
      othersRestored: null,
      ownRestored: null,
    });
  });

  it("keeps a link that is already set", async () => {
    const vertretung = await request(
      PendingRequestKind.VERTRETUNG,
      "signatures/vertretung-requests/a.png",
    );
    const linked = await entry({
      signatureKey: vertretung.signatureKey,
      requestId: "another-request",
    });
    const correction = await entry({
      signatureKey: null,
      replacesEventId: linked.id,
      requestId: "a-third-request",
    });

    await runBackfill();

    expect(await links({ linked, correction })).toEqual({
      linked: "another-request",
      correction: "a-third-request",
    });
  });
});
