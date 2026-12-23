// Hours as an admin types them into a text field: a Schulbegleiter's weekly
// hours (#578) and a child's approved hours (#577). Both features read them
// the same way; each keeps its own messages and limits in its schemas.
//
// A text field, not a number field: a number field hands over an empty value
// for text it can't read ("--80", "12abc"), which would be saved as "no
// hours" (#436, #577).

/**
 * Whole hours, or hours with a decimal comma or point and at most two
 * decimals: "20", "12,5", "7.25". Comma and point both separate the
 * decimals. Two decimals are what the columns hold (Decimal(5,2) and
 * Decimal(6,2)): a third would be rounded without a word, "7,125" saved as
 * 7,13. The number of whole hours is not limited here: each feature's schema
 * refuses too many with its own message.
 */
const HOURS_PATTERN = /^\d+(?:[.,]\d{1,2})?$/;

/** A number with more than two decimals: "7,125", "1.000". */
const TOO_MANY_DECIMALS_PATTERN = /^\d+[.,]\d{3,}$/;

/**
 * The hours in `raw`: null for an empty field (no hours), the number for
 * "20", "12,5" or "7.25", and undefined for anything else ("12abc", "1.2.3",
 * "abc", "-4", "7,125"). Undefined is never saved, neither as the number the
 * text starts with nor as "no hours", nor rounded: the forms refuse it with
 * hoursTextError().
 */
export function parseHoursText(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!HOURS_PATTERN.test(trimmed)) return undefined;
  return Number(trimmed.replace(",", "."));
}

/**
 * Why a form refuses the hours in `raw`, in the feature's words, or
 * undefined when parseHoursText() reads them: more than two decimals
 * (`messages.tooPrecise`), or text that is not such a number
 * (`messages.invalid`).
 */
export function hoursTextError(
  raw: string,
  messages: { invalid: string; tooPrecise: string },
): string | undefined {
  if (parseHoursText(raw) !== undefined) return undefined;
  return TOO_MANY_DECIMALS_PATTERN.test(raw.trim())
    ? messages.tooPrecise
    : messages.invalid;
}

/**
 * Whether `hours` has at most two decimals, as many as the columns hold. For
 * the server's schemas, which get a number. Counted in hundredths with a
 * small tolerance, since numbers such as 0.1 or 7.13 are not exact in binary
 * (7.13 × 100 is 713.0000000000001).
 */
export function hasAtMostTwoDecimals(hours: number): boolean {
  const hundredths = hours * 100;
  return Math.abs(hundredths - Math.round(hundredths)) < 1e-6;
}
