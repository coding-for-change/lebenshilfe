// A sentence an admin types to confirm a deletion that loses data (#378,
// #397). The dialog shows the sentence and the server checks the typed text
// again with `matchesTypedConfirmation`, so no caller can skip it.

// Folds what a keyboard (especially a phone keyboard) may change without the
// meaning changing: case, ä/ö/ü written as ae/oe/ue, ß as ss, commas and
// periods, and any run of spaces.
function normalizeConfirmation(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `typed` is `phrase`, give or take case, umlauts, ß, commas, periods and spaces. */
export function matchesTypedConfirmation(
  typed: string | null | undefined,
  phrase: string,
): boolean {
  if (typeof typed !== "string") return false;
  return normalizeConfirmation(typed) === normalizeConfirmation(phrase);
}
