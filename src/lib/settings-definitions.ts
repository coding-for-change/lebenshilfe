import { z } from "zod";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";

// The instance settings stored in the `Setting` table, one entry per key.
// Only values that differ per instance and are no secret live here;
//
// The table stores every value as text, so number schemas coerce.
//
// - `required`: the app cannot run without it, and there is no sensible
//   default, so a missing value must stop the start.
// - `default`: used when the table has no row for the key. A setting that is
//   neither required nor has a default is optional; the code that reads it
//   falls back (for example `feedback.email` to `support.email`).
// - `public`: the value is sent to the browser (`useConfig()`). Keep it false
//   for anything only the server needs.

const LONG_TEXT_MAX_LENGTH = 2000;

const shortText = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} fehlt.`)
    .max(SHORT_TEXT_MAX_LENGTH, tooLong(label));

const longText = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} fehlt.`)
    .max(LONG_TEXT_MAX_LENGTH, tooLong(label, LONG_TEXT_MAX_LENGTH));

const email = z.email("Ungültige E-Mail-Adresse.");

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Farbe als Hexwert angeben, z. B. #0069B4.");

// A path below `public/` ("/logo.svg") or an absolute http(s) URL.
const imagePath = z
  .string()
  .trim()
  .regex(
    /^(\/[^\s]*|https?:\/\/[^\s]+)$/,
    "Pfad mit / am Anfang oder http(s)-URL angeben.",
  );

const positiveWholeNumber = (label: string) =>
  z.coerce
    .number(`${label} muss eine Zahl sein.`)
    .int(`${label} muss eine ganze Zahl sein.`)
    .min(1, `${label} muss mindestens 1 sein.`);

export type SettingDefinition<S extends z.ZodType = z.ZodType> =
  | {
      schema: S;
      required: true;
      default?: never;
      public: boolean;
    }
  | {
      schema: S;
      required: false;
      default: z.output<S>;
      public: boolean;
    };

export const settingDefinitions = {
  // Branding
  "branding.name": {
    schema: shortText("Der Name der Organisation"),
    required: true,
    public: true,
  },
  "branding.beschreibung": {
    // Optional: falls back to "{branding.name} Portal".
    schema: shortText("Die Beschreibung").optional(),
    required: false,
    default: undefined,
    public: false,
  },
  "branding.kurzname": {
    schema: shortText("Der Kurzname"),
    required: false,
    default: "Lebenshilfe",
    public: true,
  },
  "branding.vereinsname": {
    schema: shortText("Der Vereinsname"),
    required: true,
    public: false,
  },
  "branding.dateikennung": {
    schema: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]+$/, "Nur Kleinbuchstaben, Ziffern und Bindestriche."),
    required: false,
    default: "lebenshilfe",
    public: true,
  },
  "branding.farbe.primaer": {
    schema: hexColor,
    required: false,
    default: "#0069B4",
    public: false,
  },
  "branding.farbe.akzent": {
    schema: hexColor,
    required: false,
    default: "#E8540F",
    public: false,
  },
  "branding.themeFarbe": {
    schema: hexColor,
    required: false,
    default: "#ffffff",
    public: false,
  },
  "branding.hintergrundbild": {
    schema: imagePath,
    required: false,
    default: "/login.webp",
    public: true,
  },

  // Contact
  "support.email": {
    schema: email,
    required: true,
    public: true,
  },
  "feedback.email": {
    // Optional: falls back to `support.email`.
    schema: email.optional(),
    required: false,
    default: undefined,
    public: true,
  },

  /**
   * Feature flags are settings like any other:
   * - key "feature.<name>", schema z.stringbool(), required: false
   * - default chosen so that existing instances keep their behaviour
   * - public: true only if a client component needs it (e.g. the menu)
   * A disabled feature must be hidden in the menu AND unreachable:
   * its pages and server actions check the flag too, not only the menu.
   */
  "feature.beispiel": {
    schema: z.stringbool(),
    required: false,
    default: false,
    public: true,
  },

  // Map
  "karte.mittelpunkt.breite": {
    schema: z.coerce
      .number("Breitengrad muss eine Zahl sein.")
      .min(-90, "Breitengrad liegt zwischen -90 und 90.")
      .max(90, "Breitengrad liegt zwischen -90 und 90."),
    required: true,
    public: true,
  },
  "karte.mittelpunkt.laenge": {
    schema: z.coerce
      .number("Längengrad muss eine Zahl sein.")
      .min(-180, "Längengrad liegt zwischen -180 und 180.")
      .max(180, "Längengrad liegt zwischen -180 und 180."),
    required: true,
    public: true,
  },
  "karte.zoom.standard": {
    schema: z.coerce
      .number("Zoomstufe muss eine Zahl sein.")
      .int("Zoomstufe muss eine ganze Zahl sein.")
      .min(0, "Zoomstufe liegt zwischen 0 und 22.")
      .max(22, "Zoomstufe liegt zwischen 0 und 22."),
    required: false,
    default: 11,
    public: true,
  },
  "karte.mapId": {
    schema: shortText("Die Map-ID"),
    required: false,
    default: "DEMO_MAP_ID",
    public: true,
  },

  // Business rules
  "einladung.gueltigkeitTage": {
    schema: positiveWholeNumber("Die Gültigkeit der Einladung"),
    required: false,
    default: 7,
    public: false,
  },
  "passwort.resetGueltigkeitStunden": {
    schema: positiveWholeNumber("Die Gültigkeit des Links"),
    required: false,
    default: 1,
    public: false,
  },

  // Form placeholders
  "formular.platzhalter.email": {
    schema: email,
    required: false,
    default: "name@beispiel.de",
    public: true,
  },
  "formular.beispiel.schule": {
    schema: shortText("Das Beispiel"),
    required: false,
    default: "z.B. Grundschule am Marktplatz",
    public: true,
  },
  "formular.beispiel.kostentraeger": {
    schema: shortText("Das Beispiel"),
    required: false,
    default: "z.B. Bezirk / Jugendamt",
    public: true,
  },
  "formular.beispiel.ferienplan": {
    schema: shortText("Das Beispiel"),
    required: false,
    default: "z.B. Ferienplan 2026/27",
    public: true,
  },

  // Privacy notice (/datenschutz, rendered on the server)
  "datenschutz.verantwortlicher.anschrift": {
    schema: longText("Die Anschrift"),
    required: true,
    public: false,
  },
  "datenschutz.vertretung": {
    schema: shortText("Die Vertretung"),
    required: true,
    public: false,
  },
  "datenschutz.kontakt.email": {
    schema: email,
    required: true,
    public: false,
  },
  "datenschutz.kontakt.telefon": {
    schema: shortText("Die Telefonnummer").optional(),
    required: false,
    default: undefined,
    public: false,
  },
  "datenschutz.dsb": {
    schema: longText("Die Angabe zur/zum Datenschutzbeauftragten"),
    required: true,
    public: false,
  },
  "datenschutz.maildienstleister": {
    schema: shortText("Der E-Mail-Dienstleister"),
    required: true,
    public: false,
  },
  "datenschutz.aufsichtsbehoerde": {
    schema: longText("Die Aufsichtsbehörde"),
    required: true,
    public: false,
  },
  "datenschutz.kontaktweg": {
    // Optional: falls back to `datenschutz.kontakt.email`.
    schema: shortText("Der Kontaktweg").optional(),
    required: false,
    default: undefined,
    public: false,
  },
  "datenschutz.kontaktSorgeberechtigte": {
    // Optional: falls back to `datenschutz.kontakt.email`.
    schema: shortText("Der Kontakt für Sorgeberechtigte").optional(),
    required: false,
    default: undefined,
    public: false,
  },
  "datenschutz.stand": {
    schema: shortText("Der Stand"),
    required: true,
    public: false,
  },
} satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof settingDefinitions;

export type SettingValue<K extends SettingKey> = z.output<
  (typeof settingDefinitions)[K]["schema"]
>;

export type PublicSettingKey = {
  [K in SettingKey]: (typeof settingDefinitions)[K]["public"] extends true
    ? K
    : never;
}[SettingKey];

export type PublicSettings = {
  [K in PublicSettingKey]: SettingValue<K>;
};

/**
 * The keys of all feature flags: public settings whose key starts with "feature.".
 *
 * Used wherever something depends on a flag (e.g. NavItem.flag), so that only real
 * flags are accepted and a typo or a non-flag key like "branding.name" is a type error.
 * New flags are included automatically once they are defined as public settings
 * under "feature.*"; with no flag defined, this type is never.
 */
export type FeatureFlagKey = Extract<PublicSettingKey, `feature.${string}`>;
