import { describe, expect, it } from "vitest";
import {
  EMPTY_CHILD_FORM,
  approvedHoursError,
  parseApprovedHours,
  type ChildWizardFormState,
} from "../schemas";
import {
  pickFirstError,
  validateWizardStep,
  wizardInput,
} from "./wizard-validation";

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

    // A minus sign can be typed into the field. A negative value is refused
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

    // #577: the fields were number fields, which hand over an empty value
    // for text they can't read ("--80"), and "12,5" was no number to the
    // code: both went on as "no hours". Now they are text fields, and what
    // the form can't read is refused under its field.
    it.each([
      [
        "--80",
        "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
      ],
      [
        "-",
        "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
      ],
      [
        "12abc",
        "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
      ],
      [
        "6,25",
        "Die genehmigte direkte Leistung muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5.",
      ],
      [
        "6,555",
        "Die genehmigte direkte Leistung muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5.",
      ],
    ])("refuses the direct hours %j under the field", (raw, message) => {
      expect(validateWizardStep(1, form({ approvedDirectHours: raw }))).toEqual(
        { approvedDirectHours: message },
      );
    });

    it("names the indirect hours in their message", () => {
      expect(
        validateWizardStep(1, form({ approvedIndirectHours: "vier" })),
      ).toEqual({
        approvedIndirectHours:
          "Die genehmigte indirekte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
      });
    });

    it("passes hours with a decimal comma", () => {
      expect(
        validateWizardStep(
          1,
          form({ approvedDirectHours: "12,5", approvedIndirectHours: "4,0" }),
        ),
      ).toBe(null);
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

describe("parseApprovedHours: the approved hours field", () => {
  it.each([
    ["80", 80],
    ["4.5", 4.5],
    ["12,5", 12.5],
    [" 12 ", 12],
    ["0", 0],
    ["6,25", 6.25],
  ])("reads %j as %f", (raw, hours) => {
    expect(parseApprovedHours(raw)).toBe(hours);
  });

  it.each([[""], ["   "]])("reads an empty field (%j) as no hours", (raw) => {
    expect(parseApprovedHours(raw)).toBe(null);
  });

  it("reads a negative number as typed, for the schema to refuse", () => {
    expect(parseApprovedHours("-80")).toBe(-80);
    expect(parseApprovedHours(" -12,5 ")).toBe(-12.5);
  });

  // Never "no hours" (#577), never the number the text starts with.
  it.each(["--80", "-", "abc", "12abc", "1.2.3", ".5", "6,555", "8 0"])(
    "reads nothing from %j",
    (raw) => {
      expect(parseApprovedHours(raw)).toBe(undefined);
    },
  );
});

describe("approvedHoursError", () => {
  it.each(["", "80", "12,5", "12.5", "0", "9999", "-80"])(
    "has nothing against %j (a negative number is the schema's)",
    (raw) => {
      expect(approvedHoursError("approvedDirectHours", raw)).toBe(undefined);
    },
  );

  it("judges the digits after a minus like the rest", () => {
    expect(approvedHoursError("approvedDirectHours", "-6,555")).toBe(
      "Die genehmigte direkte Leistung muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5.",
    );
  });
});

describe("wizardInput: what the wizard sends", () => {
  it("sends the hours as typed, with a decimal comma, and no hours for an empty field", () => {
    expect(
      wizardInput(
        form({ approvedDirectHours: "12,5", approvedIndirectHours: "" }),
      ),
    ).toEqual({
      input: expect.objectContaining({
        firstName: "Mia",
        lastName: "Beispiel",
        approvedDirectHours: 12.5,
        approvedIndirectHours: null,
      }),
    });
  });

  // #577: nothing the form can't read is sent as "no hours", whichever
  // button saves.
  it("sends nothing while the hours can't be read, and names their step", () => {
    expect(wizardInput(form({ approvedIndirectHours: "--80" }))).toEqual({
      step: 1,
      errors: {
        approvedIndirectHours:
          "Die genehmigte indirekte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
      },
    });
  });

  // The school is picked from a list, so the schema's own check of it is a
  // safety net: the wizard then sends nothing either, and goes back to the
  // step with the school, Stammdaten.
  it("sends nothing when the schema refuses a field no step checks", () => {
    expect(wizardInput(form({ schoolId: "" }))).toEqual({
      step: 0,
      errors: { schoolId: expect.any(String) },
    });
    expect(wizardInput(form({ kostentraegerId: "" }))).toEqual({
      step: 1,
      errors: { kostentraegerId: expect.any(String) },
    });
  });

  it("names the first step when a name is missing", () => {
    expect(wizardInput(form({ lastName: "" }))).toEqual({
      step: 0,
      errors: { lastName: "Nachname fehlt." },
    });
  });

  it("trims the names and the texts, and sends an empty text as none", () => {
    expect(
      wizardInput(
        form({
          firstName: " Mia ",
          bescheid: "  ",
          sbIb: " SB-IB 12 ",
          bemerkung: "",
          kostentraegerId: "kostentraeger-1",
          schoolId: "school-1",
        }),
      ),
    ).toEqual({
      input: {
        firstName: "Mia",
        lastName: "Beispiel",
        leosOne: false,
        bescheid: null,
        sbIb: "SB-IB 12",
        approvedDirectHours: null,
        approvedIndirectHours: null,
        vorviertelstunde: false,
        nachviertelstunde: false,
        ausflugSchullandheim: false,
        schweigepflichtsentbindung: false,
        bemerkung: null,
        kostentraegerId: "kostentraeger-1",
        schoolId: "school-1",
      },
    });
  });
});
