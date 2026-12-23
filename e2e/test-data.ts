// The fixed test data every end-to-end test starts from (e2e/seed.ts writes
// it). Made-up names and test credentials for a local, throwaway app only.

/** The password of every seeded account. */
export const PASSWORD = "E2E-nur-zum-Testen-2026!";

/** The Hauptadmin (role OWNER), with two-factor authentication set up. */
export const HAUPTADMIN = {
  name: "Toni Hauptadmin",
  email: "hauptadmin@example.test",
  /**
   * The TOTP secret, as Better Auth stores it (encrypted) and as an
   * authenticator app would get it from the QR code.
   */
  totpSecret: "e2e-totp-secret-for-tests-only-1",
  backupCodes: ["E2E01-TEST1", "E2E02-TEST2"],
} as const;

/**
 * A password the "Passwort vergessen" tests set. Made up and long, so Have I
 * Been Pwned, which the app asks on every reset, does not know it.
 */
export const NEW_PASSWORD = "E2E-neues-Passwort-nach-Reset-7Qx!";

/** A Schulbegleiter with an account, assigned to CHILD on every weekday. */
export const SCHULBEGLEITER = {
  name: "Sam Beispiel",
  email: "schulbegleiter@example.test",
} as const;

/**
 * A second Schulbegleiter, with an account but no assignment: a test adds
 * their entries for CHILD itself (seed.ts, addSchulbegleiter).
 */
export const SECOND_SCHULBEGLEITER = {
  name: "Robin Muster",
  email: "zweite-schulbegleitung@example.test",
} as const;

/**
 * A Schulbegleiter whose invitation is still open: a profile, but no account
 * yet (seed.ts, addInvitedSchulbegleiter).
 */
export const INVITED_SCHULBEGLEITER = {
  name: "Luca Eingeladen",
  email: "eingeladene-schulbegleitung@example.test",
} as const;

/**
 * An admin (role ADMIN) who has not set up two-factor authentication yet
 * (seed.ts, addAdminWithoutTwoFactor).
 */
export const NEW_ADMIN = {
  name: "Kim Neuadmin",
  email: "neuer-admin@example.test",
} as const;

export const SCHOOL = "Grundschule am Testweg";
export const COST_BEARER = "Bezirk Testland";

export const CHILD = { firstName: "Mia", lastName: "Testkind" } as const;
export const CHILD_NAME = `${CHILD.firstName} ${CHILD.lastName}`;

/** The child's Stundenplan, the same on Monday to Friday. */
export const SCHOOL_DAY = { startTime: "08:00", endTime: "12:30" } as const;

/**
 * A second child at the same school that no seeded Schulbegleiter supports
 * and for which none has a Vertretung planned (seed.ts, addOtherChild): a
 * name the Schulbegleiter types for a Vertretung.
 */
export const OTHER_CHILD = { firstName: "Ella", lastName: "Beispiel" } as const;
export const OTHER_CHILD_NAME = `${OTHER_CHILD.firstName} ${OTHER_CHILD.lastName}`;

/** The other child's Stundenplan, the same on Monday to Friday. */
export const OTHER_SCHOOL_DAY = {
  startTime: "09:00",
  endTime: "13:00",
} as const;

/** A name no child has. */
export const UNKNOWN_CHILD_NAME = "Noah Unbekannt";
