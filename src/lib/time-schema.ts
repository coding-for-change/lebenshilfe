import { z } from "zod";
import { isEndTime, isStartTime, spanMinutes } from "./dates";

// The Zod schemas for the times of an entry, for the schemas of every feature
// (#399). What a time is, is in dates.ts ("Times of day"). Each feature keeps
// its own message for a wrong time.

/** A start time, "HH:MM" from 00:00 to 23:59. */
export const startTimeSchema = (message: string) =>
  z.string().refine((value): boolean => isStartTime(value), message);

/** An end time, "HH:MM" from 00:00 to 23:59, or "24:00", the end of the day. */
export const endTimeSchema = (message: string) =>
  z.string().refine((value): boolean => isEndTime(value), message);

/** The message for an entry whose end is not after its start. */
export const END_NOT_AFTER_START_ERROR = "Ende muss nach Start liegen.";

/**
 * Whether an entry's end lies after its start. Also false when either is not
 * a time, so the refusal never depends on comparing text.
 */
export function endsAfterStart(startTime: string, endTime: string): boolean {
  return spanMinutes(startTime, endTime) > 0;
}
