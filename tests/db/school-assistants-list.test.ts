import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { Role } from "@/generated/prisma";
import { updateSchoolAssistantAction } from "@/features/school-assistants/actions";
import {
  SchoolAssistantsTable,
  serializeProfile,
} from "@/features/school-assistants";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { actAs } from "../session";
import { runInTimeZone } from "../time-zone";
import {
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The admin list of Schulbegleiter (/admin/school-assistants) with an
// Einführungstag whose year is below 1000, for example when an admin drops a
// digit (0202 for 2026). The server stores it as typed. Read back, it lost its
// leading zero ("202-09-01"), the date formatter refused it, and the list
// failed to render for every admin, with no way to fix the date in the app.
// Rendered here as the page renders it on the server; the calendar date must
// not depend on the server's time zone.

describeDb(
  "the Schulbegleiter list with an Einführungstag before the year 1000",
  () => {
    describe.each(["UTC", "America/New_York"])(
      "on a server set to %s",
      (timeZone) => {
        runInTimeZone(timeZone);

        let profileId: string;

        beforeEach(async () => {
          await resetDatabase();
          profileId = (await createSchoolAssistant()).profile.id;
          actAs(await createUser(Role.ADMIN));
        });

        it.each([
          // [as typed, as the list shows it]
          ["0202-09-01", "01.09.202"],
          ["0999-12-31", "31.12.999"],
          ["0050-09-01", "01.09.50"],
        ])("%s", async (introductionDay, shown) => {
          ok(await updateSchoolAssistantAction(profileId, { introductionDay }));

          // What the page does: list, serialize, render.
          const profiles = (await SchoolAssistantsFacade.list()).map(
            serializeProfile,
          );
          expect(profiles.map((p) => p.introductionDay)).toEqual([
            introductionDay,
          ]);

          const html = renderToStaticMarkup(
            createElement(SchoolAssistantsTable, { profiles, workshops: [] }),
          );
          // In the table and in the card for phones.
          expect(html.split(shown)).toHaveLength(3);
        });
      },
    );
  },
);
