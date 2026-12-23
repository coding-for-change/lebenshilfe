import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import { createVertretungRequestAction } from "@/features/vertretung-requests/actions";
import { createIndirectEventByNameAction } from "@/features/timesheet/actions";
import type { ActionResult } from "@/lib/action-result";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createSchedule,
  createSchoolAssistant,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// A request's send time is the moment the Schulbegleiter sent it: the server
// takes it when the submission arrives, before anything else, and stores it
// as the request's `createdAt`, which orders a day's requests "in the order
// they were sent". Here the clock moves on a minute at each step the server
// takes for the request after that (looking up the typed name, storing the
// signature), so a time taken later than the arrival would show. Every name
// is made up.

/** The steps after the arrival: each moves the clock on a minute. */
vi.mock("@/lib/child-matching", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/child-matching")>();
  return {
    ...actual,
    childIdsNamed: vi.fn(async (nameText: string) => {
      vi.setSystemTime(Date.now() + 60_000);
      return actual.childIdsNamed(nameText);
    }),
    exactMatchChild: vi.fn(async (nameText: string) => {
      vi.setSystemTime(Date.now() + 60_000);
      return actual.exactMatchChild(nameText);
    }),
  };
});

const MONDAY = "2026-11-02";
const SENT = new Date("2026-12-14T10:00:00.000Z");
/** The name of a child the Schulbegleiter neither supports nor covers. */
const MATCHING = "Lina Beispielkind";
/** A name no child has. */
const UNKNOWN = "Mila Musterkind";
/** The name of the Schulbegleiter's own child, which another child has too. */
const SHARED = "Kian Zweifach";

function vertretung(childNameText: string) {
  return {
    childNameText,
    date: MONDAY,
    startTime: "08:00",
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
    note: "Hilfeplan vorbereitet",
    signaturePngBase64: SIGNATURE,
  };
}

/** What the Schulbegleiter sends, and whether the admins get a note on it. */
const SENDS: [string, () => Promise<ActionResult<unknown>>, boolean][] = [
  [
    "a Vertretung by a name no child has",
    () => createVertretungRequestAction(vertretung(UNKNOWN)),
    false,
  ],
  [
    "a Vertretung by the name of a child they don't support",
    () => createVertretungRequestAction(vertretung(MATCHING)),
    false,
  ],
  [
    "a Vertretung for their own child, whose name another child has too",
    () => createVertretungRequestAction(vertretung(SHARED)),
    true,
  ],
  [
    "indirect service by a name no child has",
    () => createIndirectEventByNameAction(indirect(UNKNOWN)),
    false,
  ],
  [
    "indirect service by the name of a child they don't support",
    () => createIndirectEventByNameAction(indirect(MATCHING)),
    false,
  ],
];

describeDb("a request's send time", () => {
  let sb: TestUser;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T09:00:00.000Z"));
    await resetDatabase();
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    await createChild({ firstName: "Lina", lastName: "Beispielkind" });
    const own = await createChild({ firstName: "Kian", lastName: "Zweifach" });
    await createChild({ firstName: "Kian", lastName: "Zweifach" });
    await assign(own.id, assistant.profile.id);
    await createSchedule(own.id, { startTime: "08:00", endTime: "12:00" });
    vi.mocked(uploadSignaturePng).mockImplementation(async (key) => {
      vi.setSystemTime(Date.now() + 60_000);
      return key;
    });
  });

  afterEach(() => {
    vi.mocked(uploadSignaturePng).mockReset();
    vi.useRealTimers();
    actAs(null);
  });

  it.each(SENDS)(
    "stores the moment the Schulbegleiter sent %s as its send time",
    async (_, send, noted) => {
      actAs(sb);
      vi.setSystemTime(SENT);

      ok(await send());

      const [requests, notes] = await Promise.all([
        prisma.pendingVertretungRequest.findMany({
          where: { substituteUserId: sb.id },
          select: { createdAt: true },
        }),
        prisma.sharedNameCheck.findMany({ select: { createdAt: true } }),
      ]);
      // The server took its steps after the request arrived.
      expect(Date.now()).toBeGreaterThanOrEqual(SENT.getTime() + 2 * 60_000);
      expect(requests).toEqual([{ createdAt: SENT }]);
      expect(notes).toEqual(noted ? [{ createdAt: SENT }] : []);
    },
  );
});
