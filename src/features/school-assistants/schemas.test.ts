import { describe, expect, it } from "vitest";
import {
  DELETION_CONFIRMATION_PHRASE,
  matchesDeletionConfirmation,
} from "./schemas";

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
