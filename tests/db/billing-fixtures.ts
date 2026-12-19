import { prisma } from "@/lib/prisma";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import type {
  ExportFile,
  ExportRequest,
  UnsignedEntry,
} from "@/features/kostentraeger-export/schemas";
import { actAs, type TestUser } from "../session";
import { csvRows } from "../files";
import { createSchoolAssistant, ok } from "./helpers";

// Fixtures of the export and correction tests (export-files.test.ts,
// correction-billing.test.ts): what a cost bearer reads in an export.
// Generated test data only: every name is made up.

export const NOVEMBER = { year: 2026, month: 11 };

/** A real 1×1 PNG, as the storage returns a day's signature. */
export const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** A Schulbegleiter whose account and profile carry `name`. */
export async function namedAssistant(name: string) {
  const { user, profile } = await createSchoolAssistant();
  await prisma.user.update({ where: { id: user.id }, data: { name } });
  await prisma.schoolAssistantProfile.update({
    where: { id: profile.id },
    data: { name },
  });
  return { user: { ...user, name }, profile: { ...profile, name } };
}

/**
 * A cost-bearer export of November 2026 for one child: combined, CSV, no
 * auffüllen, no signatures, and without the unsigned entries (so it always
 * returns a file and the list of what it left out).
 */
export function childExport(
  childId: string,
  overrides: Partial<ExportRequest> = {},
): ExportRequest {
  return {
    childId,
    format: "csv",
    scope: "combined",
    from: NOVEMBER,
    to: NOVEMBER,
    fillWithIndirect: false,
    embedSignatures: false,
    exportWithoutUnsigned: true,
    ...overrides,
  };
}

/** One month of a CSV export, the way the cost bearer reads it. */
export type CsvMonth = {
  /** The day rows that bill hours: Tag, Datum, Uhrzeit, Std., SB, Bemerkungen. */
  billedDays: string[][];
  /** "Indirekte Leistung", empty without indirect hours. */
  indirect: string;
  /** "Gesamt:" */
  total: string;
};

/** Reads the first (or only) month of a CSV export file. */
export function csvMonth(file: ExportFile | { base64: string }): CsvMonth {
  const rows = csvRows(file);
  const header = rows.findIndex((row) => row[0] === "Tag");
  const indirectRow = rows.findIndex((row) => row[2] === "Indirekte Leistung");
  const totalRow = rows.findIndex((row) => row[2] === "Gesamt:");
  if (header < 0 || indirectRow < header || totalRow !== indirectRow + 1) {
    throw new Error("csvMonth: not an Einsatznachweis month");
  }
  return {
    billedDays: rows
      .slice(header + 1, indirectRow)
      .filter((row) => row[3] !== ""),
    indirect: rows[indirectRow][3],
    total: rows[totalRow][3],
  };
}

/**
 * What the child's November export bills, as `admin` exports it (this signs
 * in as `admin`): the CSV month and the entries it left out as unsigned.
 */
export async function billedInNovember(
  admin: TestUser,
  childId: string,
): Promise<CsvMonth & { unsigned: UnsignedEntry[] }> {
  actAs(admin);
  const { files, unsigned } = ok(
    await generateCostBearerExportAction(childExport(childId)),
  );
  if (files.length !== 1) throw new Error("billedInNovember: not one file");
  return { ...csvMonth(files[0]), unsigned };
}
