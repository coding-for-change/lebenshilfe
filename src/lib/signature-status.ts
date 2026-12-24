/**
 * What the app calls the signature status of an entry or a sick day, on
 * every screen (decided 2026-12-24): signed is "Unterschrieben", not yet
 * signed is "Unterschrift ausstehend". Never "Signiert", "bestätigt" or
 * "Bestätigung ausstehend": a Schulbegleiter confirms an entry by signing
 * it, and the status says what is there, a signature. Actions keep their
 * names ("Änderungen bestätigen", "Signieren").
 */
export const SIGNED_LABEL = "Unterschrieben";
export const SIGNATURE_PENDING_LABEL = "Unterschrift ausstehend";
