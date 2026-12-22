import { z } from "zod";
import { EARLIEST_YEAR, isValidIsoDate } from "./dates";
import { INVALID_DATE_ERROR } from "./iso-date";

/**
 * A real calendar date as "YYYY-MM-DD", for the Zod schemas of every feature.
 * A date of the right shape that is not on the calendar ("2026-11-32") or
 * lies before EARLIEST_YEAR ("0202-11-30") is refused with "Ungültiges
 * Datum.", see iso-date.ts.
 */
export const isoDateSchema = z
  .string()
  .refine((s): boolean => isValidIsoDate(s), INVALID_DATE_ERROR);

/**
 * The year of a month the user picks (export, Monatsbericht, Historie): from
 * EARLIEST_YEAR, like every day date, up to 3000.
 */
export const yearSchema = z.number().int().min(EARLIEST_YEAR).max(3000);
