import { describe, expect, it } from "vitest";
import {
  EMPTY_CHILD_FORM,
  parseHoursInput,
  type ChildWizardFormState,
} from "../schemas";
import { pickFirstError, validateWizardStep } from "./wizard-validation";

// The "Weiter" check of the child wizard: step 0 (Stammdaten) needs both
// names, step 1 (Verwaltung) checks the billing fields, step 2 (Übersicht)
// has nothing left to check. An error appears under the field it names.

function form(changes: Partial<ChildWizardFormState> = {}) {
  return {
    ...EMPTY_CHILD_FORM,
    firstName: "Mia",
    lastName: "Beispiel",
    ...changes,
  };
}

describe("validateWizardStep", () => {
  describe("step 0, Stammdaten", () => {
    it("passes with both names", () => {
      expect(validateWizardStep(0, form())).toBe(null);
    });

    it("names each missing name, also one of only spaces", () => {
      expect(
        validateWizardStep(0, form({ firstName: "", lastName: "   " })),
      ).toEqual({ firstName: "Vorname fehlt.", lastName: "Nachname fehlt." });
    });

    // A child's first and last name hold at most 100 characters (#442).
    it.each([
      ["firstName", "Der Vorname ist zu lang (höchstens 100 Zeichen)."],
      ["lastName", "Der Nachname ist zu lang (höchstens 100 Zeichen)."],
    ] as const)(
      "refuses a %s longer than 100 characters, in German",
      (field, message) => {
        expect(validateWizardStep(0, form({ [field]: "x".repeat(100) }))).toBe(
          null,
        );
        expect(
          validateWizardStep(0, form({ [field]: "x".repeat(101) })),
        ).toEqual({ [field]: message });
      },
    );

    it("does not look at the fields of later steps", () => {
      expect(
        validateWizardStep(0, form({ approvedDirectHours: "99999" })),
      ).toBe(null);
    });
  });

  describe("step 1, Verwaltung", () => {
    it("passes with every field filled in", () => {
      expect(
        validateWizardStep(
          1,
          form({
            leosOne: true,
            bescheid: "Bescheid vom 01.09.2026",
            sbIb: "SB-IB 12",
            approvedDirectHours: "80",
            approvedIndirectHours: "4.5",
            vorviertelstunde: true,
            nachviertelstunde: true,
            ausflugSchullandheim: true,
            schweigepflichtsentbindung: true,
            bemerkung: "Bemerkung",
            kostentraegerId: "kostentraeger-1",
          }),
        ),
      ).toBe(null);
    });

    it("passes with every optional field empty", () => {
      expect(validateWizardStep(1, form())).toBe(null);
    });

    it("refuses more hours than the field can hold", () => {
      expect(
        validateWizardStep(
          1,
          form({ approvedDirectHours: "10000", approvedIndirectHours: "9999" }),
        ),
      ).toEqual({ approvedDirectHours: "Stundenzahl ist zu groß." });
    });

    // A minus sign can be typed into the number field. The browser's own
    // check (min="0") stops "Weiter" and "Speichern", but not every save path:
    // the leave dialog's "Speichern" skips it. A negative value is refused
    // here, not saved as "no hours" (#443).
    it.each(["approvedDirectHours", "approvedIndirectHours"] as const)(
      "refuses a negative %s under the field",
      (field) => {
        expect(validateWizardStep(1, form({ [field]: "-5" }))).toEqual({
          [field]: "Stunden dürfen nicht negativ sein.",
        });
      },
    );

    it.each([
      ["bescheid", 5000, "Eingabe ist zu lang."],
      ["bemerkung", 5000, "Eingabe ist zu lang."],
      // The column holds 191 characters (#401).
      ["sbIb", 191, "SB / IB ist zu lang (höchstens 191 Zeichen)."],
    ] as const)(
      "refuses a %s longer than %i characters",
      (field, max, message) => {
        expect(validateWizardStep(1, form({ [field]: "x".repeat(max) }))).toBe(
          null,
        );
        expect(
          validateWizardStep(1, form({ [field]: "x".repeat(max + 1) })),
        ).toEqual({ [field]: message });
      },
    );

    it("does not look at the names of step 0", () => {
      expect(validateWizardStep(1, form({ firstName: "" }))).toBe(null);
    });
  });

  it("has nothing to check on the overview, step 2", () => {
    expect(validateWizardStep(2, form({ firstName: "" }))).toBe(null);
  });
});

describe("pickFirstError", () => {
  it("keeps the message of each form field and drops issues of other paths", () => {
    expect(
      pickFirstError([
        { path: ["firstName"], message: "Vorname fehlt." },
        { path: ["bemerkung"], message: "Eingabe ist zu lang." },
        { path: ["notAField"], message: "x" },
        { path: [], message: "whole form" },
        { path: [0, "firstName"], message: "nested" },
      ]),
    ).toEqual({
      firstName: "Vorname fehlt.",
      bemerkung: "Eingabe ist zu lang.",
    });
  });

  it("returns no errors for no issues", () => {
    expect(pickFirstError([])).toEqual({});
  });
});

describe("parseHoursInput: the approved hours field", () => {
  it.each([
    ["80", 80],
    ["4.5", 4.5],
    [" 12 ", 12],
    ["0", 0],
    [".5", 0.5],
  ])("reads %j as %f", (raw, hours) => {
    expect(parseHoursInput(raw)).toBe(hours);
  });

  it.each([[""], ["   "]])("reads an empty field (%j) as no hours", (raw) => {
    expect(parseHoursInput(raw)).toBe(null);
  });

  it("reads a negative number as typed, for the schema to refuse", () => {
    expect(parseHoursInput("-80")).toBe(-80);
  });
});
