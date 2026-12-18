/**
 * The entry types the cost-bearer and pool exports bill (see the queries in
 * kostentraeger-export/services): only these are billed once signed. A
 * restored entry of these types loses its signature, so it is billed only
 * after the Schulbegleiter confirms it again; sick days are never billed and
 * keep theirs. Plain strings, so the history tab can use it in the browser.
 */
export const BILLED_ENTRY_TYPES = ["WORK", "INDIRECT"] as const;

export function isBilledEntryType(type: string): boolean {
  return (BILLED_ENTRY_TYPES as readonly string[]).includes(type);
}
