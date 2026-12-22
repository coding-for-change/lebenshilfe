import { z } from "zod";
import { currentMonthInBerlin, type IsoDate } from "@/lib/dates";
import { yearSchema } from "@/lib/iso-date-schema";

const MonthMarkerSchema = z.object({
  year: yearSchema,
  month: z.number().int().min(1).max(12),
});

const monthIndex = (marker: { year: number; month: number }) =>
  marker.year * 12 + (marker.month - 1);

export const ExportRequestSchema = z
  .object({
    childId: z.string().min(1, "Kein Kind ausgewählt."),
    format: z.enum(["pdf", "xlsx", "csv"]),
    scope: z.enum(["combined", "per-assistant"]),
    from: MonthMarkerSchema,
    to: MonthMarkerSchema,
    fillWithIndirect: z.boolean(),
    embedSignatures: z.boolean(),
    // Set after the admin saw the warning about unsigned entries and chose to
    // export without them. Unsigned entries are never billed either way.
    exportWithoutUnsigned: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    const span = monthIndex(value.to) - monthIndex(value.from);
    if (span < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "Der End-Monat liegt vor dem Start-Monat.",
      });
    } else if (span > 23) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "Es können höchstens 24 Monate auf einmal exportiert werden.",
      });
    }

    // The Berlin month, here in the browser and on the server alike.
    if (monthIndex(value.to) > monthIndex(currentMonthInBerlin())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "Der Zeitraum darf nicht in der Zukunft liegen.",
      });
    }
  });

export type ExportRequest = z.infer<typeof ExportRequestSchema>;
export type ExportFormat = ExportRequest["format"];
export type ExportScope = ExportRequest["scope"];

export const PoolExportRequestSchema = z
  .object({
    poolId: z.string().min(1, "Kein Pool ausgewählt."),
    format: z.enum(["pdf", "xlsx", "csv"]),
    scope: z.enum(["combined", "per-assistant"]),
    from: MonthMarkerSchema,
    to: MonthMarkerSchema,
    embedSignatures: z.boolean(),
    exportWithoutUnsigned: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    const span = monthIndex(value.to) - monthIndex(value.from);
    if (span < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "Der End-Monat liegt vor dem Start-Monat.",
      });
    } else if (span > 23) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "Es können höchstens 24 Monate auf einmal exportiert werden.",
      });
    }

    // The Berlin month, here in the browser and on the server alike.
    if (monthIndex(value.to) > monthIndex(currentMonthInBerlin())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "Der Zeitraum darf nicht in der Zukunft liegen.",
      });
    }
  });

export type PoolExportRequest = z.infer<typeof PoolExportRequestSchema>;

/** Labels for the format select in the export dialog. */
export const FORMAT_OPTIONS: { value: ExportFormat; label: string }[] = [
  { value: "pdf", label: "PDF" },
  { value: "xlsx", label: "Excel (.xlsx)" },
  { value: "csv", label: "CSV" },
];

/** Labels for the scope select in the export dialog. */
export const SCOPE_OPTIONS: { value: ExportScope; label: string }[] = [
  { value: "combined", label: "Zusammengefasst (alle Schulbegleiter)" },
  { value: "per-assistant", label: "Pro Schulbegleiter (eine Datei je SB)" },
];

/** A Schulbegleiter's signature in a day row of the PDF. */
export type DaySignature = {
  /** Storage key of the signature image. */
  key: string;
  schulbegleiterName: string;
};

/** A single calendar-day row of the Einsatznachweis table. */
export type ExportDay = {
  iso: IsoDate;
  dateLabel: string;
  weekday: string;
  isWeekend: boolean;
  /** Joined time ranges for the day, e.g. "08:00 - 14:00". Empty if no entry. */
  uhrzeit: string;
  hours: number;
  schulbegleiter: string;
  bemerkungen: string;
  /**
   * The day's signatures, one per Schulbegleiter (that of their first entry
   * of the day), in the order the row lists them. A shared day shows each
   * Schulbegleiter's signature (#413). Empty on a day without entries.
   */
  signatures: DaySignature[];
};

/** One month sheet of the Einsatznachweis. */
export type ExportMonth = {
  year: number;
  month: number;
  /** "Mrz 26" */
  label: string;
  days: ExportDay[];
  /** Billed direct service hours in the month. */
  directHours: number;
  /**
   * Indirect service hours. Always 0 for now — the system has no representation
   * of indirekte Leistung yet. Phase 2 will populate this and the export keeps
   * a dedicated row for it.
   */
  indirectHours: number;
  totalHours: number;
};

/**
 * A complete Einsatznachweis document for one subject (a child or a pool). For
 * `per-assistant` scope, one document is produced per Schulbegleiter.
 */
export type ExportDocument = {
  subjectName: string;
  /** Set for `per-assistant` documents, `null` for the combined document. */
  schulbegleiterName: string | null;
  months: ExportMonth[];
};

/**
 * A signature the PDF should show but doesn't: the image could not be
 * downloaded or read. The export is still delivered (decided for #94), and
 * the admin is told, to export again once the storage is reachable.
 */
export type MissingSignature = {
  date: IsoDate;
  schulbegleiterName: string;
};

/** A rendered, downloadable export file. */
export type ExportFile = {
  filename: string;
  mimeType: string;
  base64: string;
};

/**
 * An entry the export leaves out because the Schulbegleiter has not signed it
 * yet: created or corrected by an admin, awaiting confirmation in the app.
 */
export type UnsignedEntry = {
  date: IsoDate;
  schulbegleiterName: string;
  startTime: string | null;
  endTime: string | null;
  type: "WORK" | "INDIRECT";
  /**
   * true: an admin corrected a signed entry; false: an admin created it, or
   * restored a deleted entry (which comes back without a signature).
   */
  isCorrection: boolean;
};
