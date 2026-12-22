import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { downloadObject } from "@/lib/storage";
import {
  generateCostBearerExportAction,
  generatePoolExportAction,
} from "@/features/kostentraeger-export/actions";
import { actAs, type TestUser } from "../session";
import { readPdf } from "../pdf";
import { describeInEachTimeZone } from "../time-zone";
import {
  createChild,
  createEntry,
  createPool,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";
import {
  PNG_1X1,
  childExport,
  csvMonth,
  namedAssistant,
} from "./billing-fixtures";

// An export period that ends in December runs up to and including
// 31 December; the day after it is 1 January of the next year. The admin is
// first told about the entries of the period that still wait for a
// signature, so that check has to cover 31 December too, and nothing of
// January. December 2025 lies in the past, as an exported month must.
// 1 December 2025 is a Monday, 31 December a Wednesday.
// Generated test data only: every name is made up.

const DECEMBER_2025 = { year: 2025, month: 12 };
const SB_NAME = "Sam Beispiel";

describeDb("Kostenträger export: a period that ends in December", () => {
  let admin: TestUser;
  let sb: TestUser;
  let childId: string;
  let poolId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.mocked(downloadObject).mockReset();
    vi.mocked(downloadObject).mockResolvedValue(PNG_1X1);
    admin = await createUser(Role.ADMIN);
    const assistant = await namedAssistant(SB_NAME);
    sb = assistant.user;
    childId = (await createChild({ firstName: "Mia", lastName: "Testkind" }))
      .id;
    poolId = (
      await createPool({
        name: "Pool Nord",
        profileIds: [assistant.profile.id],
      })
    ).id;
  });

  const subjects = [
    {
      what: "a child",
      of: () => ({ userId: sb.id, childId }),
      exportDecember: () =>
        generateCostBearerExportAction(
          childExport(childId, {
            from: DECEMBER_2025,
            to: DECEMBER_2025,
            exportWithoutUnsigned: false,
          }),
        ),
      filename: "Einsatznachweis_Mia_Testkind_2025-12.csv",
    },
    {
      what: "a pool",
      of: () => ({ userId: sb.id, poolId }),
      exportDecember: () =>
        generatePoolExportAction({
          poolId,
          format: "csv",
          scope: "combined",
          from: DECEMBER_2025,
          to: DECEMBER_2025,
          embedSignatures: false,
          exportWithoutUnsigned: false,
        }),
      filename: "Einsatznachweis_Pool_Nord_2025-12.csv",
    },
  ];

  describeInEachTimeZone("December 2025", () => {
    describe.each(subjects)("for $what", ({ of, exportDecember, filename }) => {
      it("holds the export back for an entry on 31 December that waits for a signature", async () => {
        await signedEntry({ ...of(), date: "2025-12-01" });
        await createEntry({ ...of(), date: "2025-12-31" });
        actAs(admin);

        expect(ok(await exportDecember())).toEqual({
          files: [],
          unsigned: [
            {
              date: "2025-12-31",
              schulbegleiterName: SB_NAME,
              startTime: "08:00",
              endTime: "12:00",
              type: "WORK",
              isCorrection: false,
            },
          ],
          missingSignatures: [],
        });
      });

      it("bills 1 to 31 December, and is not held back by entries of the next January", async () => {
        await signedEntry({ ...of(), date: "2025-11-28" });
        await signedEntry({ ...of(), date: "2025-12-01" });
        await signedEntry({
          ...of(),
          date: "2025-12-31",
          startTime: "09:00",
          endTime: "11:30",
        });
        await signedEntry({ ...of(), date: "2026-01-01" });
        await createEntry({ ...of(), date: "2026-01-02" });
        actAs(admin);

        const { files, unsigned } = ok(await exportDecember());

        expect(unsigned).toEqual([]);
        expect(files.map((f) => f.filename)).toEqual([filename]);
        // 4,00 h on Monday 1 December and 09:00-11:30 = 2,50 h on
        // Wednesday 31 December; 28 November and January are not billed.
        expect(csvMonth(files[0])).toEqual({
          billedDays: [
            ["Mo", "01.12.25", "08:00 - 12:00", "4,00", SB_NAME, ""],
            ["Mi", "31.12.25", "09:00 - 11:30", "2,50", SB_NAME, ""],
          ],
          indirect: "",
          total: "6,50",
        });
      });
    });

    it("names the Schulbegleiter on each December sheet of a per-Schulbegleiter PDF, and makes none for January's", async () => {
      const alex = (await namedAssistant("Alex Muster")).user;
      // Worked for the child in the next January only: no December sheet.
      const kim = (await namedAssistant("Kim Probe")).user;
      await signedEntry({ userId: sb.id, childId, date: "2025-12-31" });
      await signedEntry({
        userId: alex.id,
        childId,
        date: "2025-12-30",
        startTime: "10:00",
        endTime: "12:00",
      });
      await signedEntry({ userId: kim.id, childId, date: "2026-01-02" });
      actAs(admin);

      const { files } = ok(
        await generateCostBearerExportAction(
          childExport(childId, {
            format: "pdf",
            scope: "per-assistant",
            from: DECEMBER_2025,
            to: DECEMBER_2025,
          }),
        ),
      );

      expect(files.map((f) => f.filename)).toEqual([
        "Einsatznachweis_Mia_Testkind_Alex_Muster_2025-12.pdf",
        "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2025-12.pdf",
      ]);
      const sheets = await Promise.all(files.map((file) => readPdf(file)));
      expect(
        sheets.map(([page]) =>
          page.lines.filter(([label]) =>
            ["für:", "Monat / Jahr:", "SchulbegleiterIn:", "Gesamt:"].includes(
              label,
            ),
          ),
        ),
      ).toEqual([
        [
          ["für:", "Mia Testkind"],
          ["Monat / Jahr:", "Dez 25"],
          ["SchulbegleiterIn:", "Alex Muster"],
          ["Gesamt:", "2,00"],
        ],
        [
          ["für:", "Mia Testkind"],
          ["Monat / Jahr:", "Dez 25"],
          ["SchulbegleiterIn:", SB_NAME],
          ["Gesamt:", "4,00"],
        ],
      ]);
    });

    it("makes a pool's per-Schulbegleiter December sheet only for those who worked in December", async () => {
      // Kim Probe is in the pool too, but worked there in January only.
      const kim = await namedAssistant("Kim Probe");
      await prisma.schoolAssistantProfile.update({
        where: { id: kim.profile.id },
        data: { poolId },
      });
      await signedEntry({ userId: sb.id, poolId, date: "2025-12-31" });
      await signedEntry({ userId: kim.user.id, poolId, date: "2026-01-02" });
      actAs(admin);

      const { files, unsigned } = ok(
        await generatePoolExportAction({
          poolId,
          format: "csv",
          scope: "per-assistant",
          from: DECEMBER_2025,
          to: DECEMBER_2025,
          embedSignatures: false,
          exportWithoutUnsigned: false,
        }),
      );

      expect(unsigned).toEqual([]);
      expect(files.map((f) => f.filename)).toEqual([
        "Einsatznachweis_Pool_Nord_Sam_Beispiel_2025-12.csv",
      ]);
      expect(csvMonth(files[0]).billedDays).toEqual([
        ["Mi", "31.12.25", "08:00 - 12:00", "4,00", SB_NAME, ""],
      ]);
    });
  });
});
