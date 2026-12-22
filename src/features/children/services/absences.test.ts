import { beforeEach, describe, expect, it, vi } from "vitest";
import { duplicateKeyError, errorData } from "../../../../tests/prisma-errors";

// Which errors of the insert createAbsenceIfNone takes for "the child already
// has a sick day on that date" (#416), against a stubbed client, with the
// errors a real MySQL gives through Prisma 7 (tests/prisma-errors.ts). The
// real database refusing a second sick day is tested in
// tests/db/child-view-sick-reports.test.ts.
const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { childAbsence: { create } } }));

import { createAbsenceIfNone } from "./absences";

const DATA = {
  childId: "child-1",
  date: new Date("2026-11-02T00:00:00.000Z"),
  note: "Fieber",
  createdByUserId: "user-1",
};

/** MySQL refusing a second row on `index` of child_absence. */
function duplicateOn(index: string) {
  return duplicateKeyError({
    modelName: "ChildAbsence",
    table: "child_absence",
    index,
    value: "child-1-2026-11-02",
  });
}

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
      duplicateOn("child_absence_childId_date_key"),
    ],
    // In `next dev` the error can come from another copy of the generated
    // client, so it is not an instance of this copy's error class.
    [
      "the same error from another copy of the client",
      errorData(duplicateOn("child_absence_childId_date_key")),
    ],
    ["the code without an index", { code: "P2002", meta: {} }],
    ["the code without meta", { code: "P2002" }],
  ])("returns null for %s", async (_, error) => {
    create.mockRejectedValueOnce(error);

    await expect(createAbsenceIfNone(DATA)).resolves.toBeNull();
  });

  it.each<[string, unknown]>([
    ["a duplicate on another unique index", duplicateOn("PRIMARY")],
    [
      "the same from another copy of the client",
      errorData(duplicateOn("PRIMARY")),
    ],
    [
      "another Prisma error (an unknown child)",
      {
        code: "P2003",
        meta: {
          modelName: "ChildAbsence",
          driverAdapterError: {
            cause: { constraint: { fields: ["childId"] } },
          },
        },
      },
    ],
    ["an error without a code", new Error("Connection lost")],
    ["a thrown value that is not an object", "Connection lost"],
    ["null", null],
  ])("rethrows %s", async (_, error) => {
    create.mockRejectedValueOnce(error);

    await expect(createAbsenceIfNone(DATA)).rejects.toBe(error);
  });
});
