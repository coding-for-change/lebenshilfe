import { describe, expect, it } from "vitest";
import {
  DELETION_CONFIRMATION_PHRASE,
  lacksZvNote,
  matchesDeletionConfirmation,
  parseWeeklyHours,
} from "./schemas";

describe("parseWeeklyHours", () => {
  it.each([
    ["", null],
    ["   ", null],
    ["20", 20],
    [" 20 ", 20],
    ["0", 0],
    ["12,5", 12.5],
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
