import { describe, expect, it } from "vitest";
import {
  DELETION_CONFIRMATION_PHRASE,
  lacksZvNote,
  matchesDeletionConfirmation,
  parseWeeklyHours,
  WEEKLY_HOURS_INVALID,
  WEEKLY_HOURS_TOO_PRECISE,
  weeklyHoursError,
} from "./schemas";

describe("parseWeeklyHours", () => {
  it.each([
    ["", null],
    ["   ", null],
    ["20", 20],
    [" 20 ", 20],
    ["0", 0],
    ["8", 8],
    ["12,5", 12.5],
    ["12.5", 12.5],
    ["0,25", 0.25],
    ["7.25", 7.25],
    ["168", 168],
  ])("reads %j as %j", (typed, hours) => {
    expect(parseWeeklyHours(typed)).toBe(hours);
  });

  // Text that is not a number of hours is neither the number it starts with
  // nor "no hours" (#436).
  it.each([
    "12abc",
    "abc",
    "1.2.3",
    "12,5h",
    "12,5,0",
    "1e3",
    "-4",
    "12,",
    ",5",
    "Infinity",
    "1 2",
  ])("reads %j as not a number", (typed) => {
    expect(parseWeeklyHours(typed)).toBeUndefined();
  });

  // Comma and point both separate the decimals. The column keeps two
  // (Decimal(5,2)), so a third would be rounded without a word: "7,125"
  // saved as 7,13. More than two decimals are refused instead.
  it.each(["1.000", "1,000", "12.345", "7,125"])(
    "refuses %j, with more than two decimals",
    (typed) => {
      expect(parseWeeklyHours(typed)).toBeUndefined();
    },
  );
});

describe("weeklyHoursError", () => {
  it.each(["", "8", "12,5", "12.5", "0,25", "7.25"])(
    "has nothing against %j",
    (typed) => {
      expect(weeklyHoursError(typed)).toBeUndefined();
    },
  );

  it.each(["1.000", "1,000", "12.345", "7,125", " 7,125 "])(
    "asks for at most two decimals in %j",
    (typed) => {
      expect(weeklyHoursError(typed)).toBe(WEEKLY_HOURS_TOO_PRECISE);
    },
  );

  it.each(["abc", "12abc", "1.2.3", "12,5,0", "12,", ",5", "-4", "1e3"])(
    "asks for a number in %j",
    (typed) => {
      expect(weeklyHoursError(typed)).toBe(WEEKLY_HOURS_INVALID);
    },
  );
});

describe("lacksZvNote", () => {
  it.each([
    [true, null, true],
    [true, undefined, true],
    [true, "", true],
    [true, "   ", true],
    [true, "Bescheid kommt im Januar", false],
    [false, null, false],
    [false, "", false],
  ])("ZV %j with the note %j: %j", (active, note, lacks) => {
    expect(lacksZvNote(active, note)).toBe(lacks);
  });
});

describe("matchesDeletionConfirmation", () => {
  it("accepts the phrase as shown", () => {
    expect(matchesDeletionConfirmation(DELETION_CONFIRMATION_PHRASE)).toBe(
      true,
    );
  });

  it("accepts lower case with ae and oe for ä and ö", () => {
    expect(
      matchesDeletionConfirmation(
        "ich bestaetige, dass alle eintraege des schulbegleiters mitgeloescht werden",
      ),
    ).toBe(true);
  });

  it("ignores case", () => {
    expect(
      matchesDeletionConfirmation(
        "ICH BESTÄTIGE, DASS ALLE EINTRÄGE DES SCHULBEGLEITERS MITGELÖSCHT WERDEN",
      ),
    ).toBe(true);
  });

  it("ignores spaces at the start and end and double spaces", () => {
    expect(
      matchesDeletionConfirmation(
        "  Ich  bestätige,  dass alle Einträge   des Schulbegleiters mitgelöscht werden ",
      ),
    ).toBe(true);
  });

  it("accepts umlauts typed as a letter plus combining mark", () => {
    expect(
      matchesDeletionConfirmation(
        DELETION_CONFIRMATION_PHRASE.normalize("NFD"),
      ),
    ).toBe(true);
  });

  it("ignores a missing comma and a final period", () => {
    expect(
      matchesDeletionConfirmation(
        "Ich bestätige dass alle Einträge des Schulbegleiters mitgelöscht werden.",
      ),
    ).toBe(true);
  });

  it("rejects the phrase with a word missing", () => {
    expect(
      matchesDeletionConfirmation(
        "Ich bestätige, dass alle Einträge des mitgelöscht werden",
      ),
    ).toBe(false);
    expect(
      matchesDeletionConfirmation(
        "ich bestaetige, dass alle eintraege des schulbegleiters werden",
      ),
    ).toBe(false);
  });

  it("rejects an extra word", () => {
    expect(
      matchesDeletionConfirmation(
        "Ich bestätige nicht, dass alle Einträge des Schulbegleiters mitgelöscht werden",
      ),
    ).toBe(false);
  });

  it("rejects empty input", () => {
    expect(matchesDeletionConfirmation("")).toBe(false);
    expect(matchesDeletionConfirmation("   ")).toBe(false);
    expect(matchesDeletionConfirmation(undefined)).toBe(false);
    expect(matchesDeletionConfirmation(null)).toBe(false);
  });
});
