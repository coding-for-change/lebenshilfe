import { beforeEach, describe, expect, it, vi } from "vitest";

// Which errors of the insert createAbsenceIfNone takes for "the child already
// has a sick day on that date" (#416), against a stubbed client. The real
// database refusing a second sick day is tested in
// tests/db/child-view-sick-reports.test.ts.
const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { childAbsence: { create } } }));

import { Prisma } from "@/generated/prisma/client";
import { createAbsenceIfNone } from "./absences";

const DATA = {
  childId: "child-1",
  date: new Date("2026-11-02T00:00:00.000Z"),
  note: "Fieber",
  createdByUserId: "user-1",
};
const CHILD_DATE_INDEX = "child_absence_childId_date_key";

describe("createAbsenceIfNone", () => {
  beforeEach(() => {
    create.mockReset();
  });

  it("stores the sick day and returns it", async () => {
    create.mockResolvedValueOnce({ id: "absence-1", ...DATA });

    await expect(createAbsenceIfNone(DATA)).resolves.toEqual({
      id: "absence-1",
      ...DATA,
    });
    expect(create).toHaveBeenCalledWith({ data: DATA });
  });

  it.each<[string, unknown]>([
    [
      "Prisma's error for the (childId, date) index",
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
        meta: { modelName: "ChildAbsence", target: CHILD_DATE_INDEX },
      }),
    ],
    // In `next dev` the error can come from another copy of the generated
    // client, so it is not an instance of this copy's error class.
    [
      "the same error from another copy of the client",
      { code: "P2002", meta: { target: CHILD_DATE_INDEX } },
    ],
    ["the code without a target", { code: "P2002", meta: {} }],
    ["the code without meta", { code: "P2002" }],
  ])("returns null for %s", async (_, error) => {
    create.mockRejectedValueOnce(error);

    await expect(createAbsenceIfNone(DATA)).resolves.toBeNull();
  });

  it.each<[string, unknown]>([
    [
      "a duplicate on another unique index",
      { code: "P2002", meta: { target: "PRIMARY" } },
    ],
    [
      "another Prisma error (an unknown child)",
      { code: "P2003", meta: { field_name: "childId" } },
    ],
    ["an error without a code", new Error("Connection lost")],
    ["a thrown value that is not an object", "Connection lost"],
    ["null", null],
  ])("rethrows %s", async (_, error) => {
    create.mockRejectedValueOnce(error);

    await expect(createAbsenceIfNone(DATA)).rejects.toBe(error);
  });
});
