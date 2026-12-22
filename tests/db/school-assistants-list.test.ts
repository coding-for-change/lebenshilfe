import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { Role } from "@/generated/prisma/client";
import { updateSchoolAssistantAction } from "@/features/school-assistants/actions";
import {
  SchoolAssistantsTable,
  serializeProfile,
} from "@/features/school-assistants";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { parseIsoDate } from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { actAs } from "../session";
import { runInTimeZone } from "../time-zone";
import {
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// The admin list of Schulbegleiter (/admin/school-assistants) with an
// Einführungstag whose year is below 1000, for example when an admin drops a
// digit (0202 for 2026). The server stored it as typed. Read back, it lost its
// leading zero ("202-09-01"), the date formatter refused it, and the list
// failed to render for every admin, with no way to fix the date in the app.
// The server now refuses a year before EARLIEST_YEAR (lib/dates.ts), but a row
// saved before that check keeps its date, so the list must still show it.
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
          // Typed today, the date is refused and nothing changes.
          expect(
            await updateSchoolAssistantAction(profileId, { introductionDay }),
          ).toEqual({ ok: false, error: "Ungültiges Datum." });
          expect(
            await prisma.schoolAssistantProfile.findUniqueOrThrow({
              where: { id: profileId },
              select: { introductionDay: true },
            }),
          ).toEqual({ introductionDay: null });

          // Saved before the check, as the server stored it then.
          await prisma.schoolAssistantProfile.update({
            where: { id: profileId },
            data: { introductionDay: parseIsoDate(introductionDay) },
          });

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
