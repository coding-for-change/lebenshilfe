import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PendingRequestKind,
  PendingVertretungStatus,
} from "@/generated/prisma";
import { prisma } from "@/lib/prisma";
import LandingPage from "@/app/page";
import { serializeChild } from "@/features/children";
import { ChildrenFacade } from "@/features/children/facade";
import type { SchoolAssistantApp } from "@/features/timesheet/components/timesheet-shell";
import { confirmWorkEventsAction } from "@/features/timesheet/actions";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createVertretung,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  shownEntries,
} from "./helpers";

// Lists whose rows can be equal in what they are sorted by come in a fixed
// order: by time or name, then in the order the rows were made, and only last
// by id. Ids are random (DECISIONS.md, "New records get random ids"), so each
// test below makes the row the list shows first first, and gives it the id
// that sorts last: an order taken from the ids would show the rows the other
// way round. Every name is made up.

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

/** The row the list shows first: made first, with the id that sorts last. */
const FIRST = {
  id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
  createdAt: new Date("2026-10-01T08:00:00.000Z"),
};
/** The row the list shows second: made second, with the id that sorts first. */
const SECOND = {
  id: "00000000-0000-4000-8000-000000000000",
  createdAt: new Date("2026-10-01T09:00:00.000Z"),
};

describeDb("lists in a fixed order", () => {
  let sb: TestUser;
  let sbProfileId: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // The Wednesday after MONDAY: the start page loads that month.
    vi.setSystemTime(new Date("2026-11-04T10:00:00.000Z"));
    await resetDatabase();
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  async function startPage() {
    actAs(sb);
    return (await LandingPage()).props as View;
  }

  describe("the admin's child calendar", () => {
    it("lists a day's Vertretung blocks by time and names the substitute of the first", async () => {
      const lina = await createChild({ firstName: "Lina", lastName: "Ast" });
      const morning = await createSchoolAssistant();
      const afternoon = await createSchoolAssistant();
      await createVertretung(lina.id, morning.profile.id, {
        ...FIRST,
        date: MONDAY,
        startTime: "08:00",
        endTime: "10:00",
      });
      await createVertretung(lina.id, afternoon.profile.id, {
        ...SECOND,
        date: MONDAY,
        startTime: "12:00",
        endTime: "14:00",
      });

      const [child] = (await ChildrenFacade.list()).map(serializeChild);

      // The chip in the calendar names vertretungen[0] and joins the times.
      expect(
        child.vertretungen.map((v) => [
          v.substituteProfileId,
          `${v.startTime}–${v.endTime}`,
        ]),
      ).toEqual([
        [morning.profile.id, "08:00–10:00"],
        [afternoon.profile.id, "12:00–14:00"],
      ]);
    });
  });

  describe("the Schulbegleiter's start page", () => {
    it("lists two children of the same first name by last name", async () => {
      const albrecht = await createChild({
        ...FIRST,
        firstName: "Mia",
        lastName: "Albrecht",
      });
      const zeller = await createChild({
        ...SECOND,
        firstName: "Mia",
        lastName: "Zeller",
      });
      await assign(albrecht.id, sbProfileId, 0, { id: FIRST.id });
      await assign(zeller.id, sbProfileId, 0, { id: SECOND.id });

      expect((await startPage()).assignedChildren.map((c) => c.id)).toEqual([
        albrecht.id,
        zeller.id,
      ]);
    });

    it("lists entries of the same time, such as one for two children, in the order they were made", async () => {
      const children = [await createChild(), await createChild()];
      for (const child of children) await assign(child.id, sbProfileId);
      // One entry for both children: one row each, with one signature.
      const rows = [];
      for (const [i, made] of [FIRST, SECOND].entries()) {
        rows.push(
          await createEntry({
            ...made,
            userId: sb.id,
            childId: children[i].id,
            date: MONDAY,
            signatureKey: `signatures/events/${sb.id}/both.png`,
          }),
        );
      }

      expect((await startPage()).events.map((e) => e.id)).toEqual(
        rows.map((row) => row.id),
      );
    });

    it("lists the day's Vertretungen by time", async () => {
      const morning = await createChild();
      const afternoon = await createChild();
      await createVertretung(morning.id, sbProfileId, {
        ...FIRST,
        date: MONDAY,
        startTime: "08:00",
        endTime: "10:00",
      });
      await createVertretung(afternoon.id, sbProfileId, {
        ...SECOND,
        date: MONDAY,
        startTime: "12:00",
        endTime: "14:00",
      });

      expect(
        (await startPage()).substituteOn?.map((v) => [v.childId, v.startTime]),
      ).toEqual([
        [morning.id, "08:00"],
        [afternoon.id, "12:00"],
      ]);
    });

    it("lists two Vertretungen they reported at the same time in the order they were made, each with its own request to withdraw", async () => {
      for (const made of [FIRST, SECOND]) {
        const child = await createChild();
        const request = await prisma.pendingVertretungRequest.create({
          data: {
            ...made,
            kind: PendingRequestKind.VERTRETUNG,
            substituteUserId: sb.id,
            childNameText: "Lina Ast",
            date: dateOnly(MONDAY),
            startTime: "08:00",
            endTime: "10:00",
            signatureKey: `signatures/vertretung-requests/${sb.id}/request.png`,
            status: PendingVertretungStatus.RESOLVED,
            resolvedChildId: child.id,
          },
        });
        await createEntry({
          ...made,
          userId: sb.id,
          childId: child.id,
          date: MONDAY,
          startTime: "08:00",
          endTime: "10:00",
          requestId: request.id,
        });
      }

      expect(
        (await startPage()).substituteOn?.map((v) => v.sbRequestId),
      ).toEqual([FIRST.id, SECOND.id]);
    });
  });

  it("records the entries a Schulbegleiter confirms at once in the order of their list", async () => {
    const children = [await createChild(), await createChild()];
    for (const child of children) await assign(child.id, sbProfileId);
    // Entered by an admin, at the same time: each waits for the
    // Schulbegleiter's confirmation.
    for (const [i, made] of [FIRST, SECOND].entries()) {
      await createEntry({
        ...made,
        userId: sb.id,
        childId: children[i].id,
        date: MONDAY,
      });
    }
    const listed = (await startPage()).awaitingConfirmation.map((e) => e.id);
    expect(listed).toEqual([FIRST.id, SECOND.id]);

    actAs(sb);
    ok(
      await confirmWorkEventsAction({
        entries: await shownEntries(listed),
        signaturePngBase64: SIGNATURE,
      }),
    );

    expect(
      (await auditRecords({ action: "ENTRY_SIGNED" })).map((r) => r.objectId),
    ).toEqual(listed);
  });

  it("offers two children of the same name in the child picker in the order they were made", async () => {
    for (const made of [FIRST, SECOND]) {
      await createChild({ ...made, firstName: "Lina", lastName: "Ast" });
    }

    expect(
      (await VertretungRequestsFacade.listChildOptions()).map((c) => c.id),
    ).toEqual([FIRST.id, SECOND.id]);
  });
});
