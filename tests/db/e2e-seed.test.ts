import { beforeEach, expect, it } from "vitest";
import { ChildrenFacade } from "@/features/children/facade";
import { addOtherChild, type Seeded } from "../../e2e/seed";
import { OTHER_SCHOOL_DAY } from "../../e2e/test-data";
import { createChild, dateOnly, describeDb, resetDatabase } from "./helpers";

// The browser tests' seed (e2e/seed.ts) writes the Stundenplan where the app
// reads it: weekly plan versions per weekday (schedule_plan). The second
// child of the typed-name tests has lessons on Monday to Friday.

describeDb("the browser tests' seed", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("gives the other child a Stundenplan on Monday to Friday that the app reads", async () => {
    const seededChild = await createChild();
    const other = await addOtherChild({ child: seededChild } as Seeded);

    // Monday 7 to Sunday 13 December 2026.
    const blocks = await ChildrenFacade.getDatedSchedule(
      [other.id],
      dateOnly("2026-12-07"),
      dateOnly("2026-12-13"),
    );

    expect(
      blocks.map((b) => [b.date, b.startTime, b.endTime].join(" ")),
    ).toEqual(
      [
        "2026-12-07",
        "2026-12-08",
        "2026-12-09",
        "2026-12-10",
        "2026-12-11",
      ].map(
        (date) =>
          `${date} ${OTHER_SCHOOL_DAY.startTime} ${OTHER_SCHOOL_DAY.endTime}`,
      ),
    );
  });
});
