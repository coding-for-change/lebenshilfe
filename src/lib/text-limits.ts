/**
 * The most characters a name, an e-mail address, a school's address or
 * Google Place ID, or a note on a time entry may have (#401). That includes
 * the note on a Schulbegleiter's own sick day (decided 2026-12-21).
 *
 * 191 is what Prisma's `String` holds on MySQL (VARCHAR(191)). Without the
 * limit, a longer value passed validation and then failed in the database,
 * and the user only got the generic error. A note on a work or indirect
 * entry is stored as TEXT, but the note of an indirect-service request
 * waiting for the admin is not, so every entry note keeps to the same limit:
 * a typo in the child's name must not shorten the note a Schulbegleiter may
 * write.
 *
 * Zod's `.max()` and the `maxLength` of a form field count UTF-16 code units,
 * MySQL counts characters. A character takes one or two code units, so a
 * value that passes never holds more characters than the column.
 */
export const SHORT_TEXT_MAX_LENGTH = 191;

/**
 * The message for a value over the limit: tooLong("Der Name"). A field with
 * a lower limit names it: tooLong("Der Vorname", 100).
 */
export function tooLong(
  subject: string,
  max: number = SHORT_TEXT_MAX_LENGTH,
): string {
  return `${subject} ist zu lang (höchstens ${max} Zeichen).`;
}

/** The message for a note on a time entry that is over the limit. */
export const NOTE_TOO_LONG = tooLong("Die Notiz");
