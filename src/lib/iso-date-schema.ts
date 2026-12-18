import { z } from "zod";
import { isValidIsoDate } from "./dates";
import { INVALID_DATE_ERROR } from "./iso-date";

/**
 * A real calendar date as "YYYY-MM-DD", for the Zod schemas of every feature.
 * A date of the right shape that is not on the calendar ("2026-11-32") is
 * refused with "Ungültiges Datum.", see iso-date.ts.
 */
export const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, INVALID_DATE_ERROR);
