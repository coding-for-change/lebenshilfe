import { describe, expect, it } from "vitest";
import { deletionInUseError } from "./deletion-in-use";

// The message that refuses to delete a school or cost bearer that children or
// pools still use (#417). The facades refuse with it (tests/db/schools.test.ts,
// tests/db/cost-bearers.test.ts), and the schools page shows it before the
// admin confirms.

describe("deletionInUseError", () => {
  it("is null when no child and no pool uses it", () => {
    expect(deletionInUseError("school", 0, [])).toBe(null);
    expect(deletionInUseError("costBearer", 0, [])).toBe(null);
  });

  it.each([
    [
      "one child",
      1,
      [],
      "Diese Schule wird noch von 1 Kind besucht. Bitte zuerst dem Kind eine andere Schule zuweisen.",
    ],
    [
      "several children",
      2,
      [],
      "Diese Schule wird noch von 2 Kindern besucht. Bitte zuerst den Kindern eine andere Schule zuweisen.",
    ],
    [
      "one pool",
      0,
      ["Pool Nord"],
      "Diese Schule wird noch vom Pool „Pool Nord“ verwendet. Bitte zuerst den Pool ändern oder löschen.",
    ],
    [
      "several pools",
      0,
      ["Pool Nord", "Pool Süd"],
      "Diese Schule wird noch von den Pools „Pool Nord“ und „Pool Süd“ verwendet. Bitte zuerst die Pools ändern oder löschen.",
    ],
    [
      "children and a pool",
      3,
      ["Pool Nord"],
      "Diese Schule wird noch von 3 Kindern besucht. Außerdem wird sie noch vom Pool „Pool Nord“ verwendet. Bitte zuerst den Kindern eine andere Schule zuweisen und den Pool ändern oder löschen.",
    ],
  ])("a school with %s", (_, childCount, poolNames, message) => {
    expect(deletionInUseError("school", childCount, poolNames)).toBe(message);
  });

  it.each([
    [
      "one child",
      1,
      [],
      "Dieser Kostenträger ist noch 1 Kind zugeordnet. Bitte zuerst dem Kind einen anderen Kostenträger zuweisen.",
    ],
    [
      "several children",
      3,
      [],
      "Dieser Kostenträger ist noch 3 Kindern zugeordnet. Bitte zuerst den Kindern einen anderen Kostenträger zuweisen.",
    ],
    [
      "one pool",
      0,
      ["Pool Nord"],
      "Dieser Kostenträger wird noch vom Pool „Pool Nord“ verwendet. Bitte zuerst den Pool ändern oder löschen.",
    ],
    [
      "a child and several pools",
      1,
      ["Pool Mitte", "Pool Nord", "Pool Süd"],
      "Dieser Kostenträger ist noch 1 Kind zugeordnet. Außerdem wird er noch von den Pools „Pool Mitte“, „Pool Nord“ und „Pool Süd“ verwendet. Bitte zuerst dem Kind einen anderen Kostenträger zuweisen und die Pools ändern oder löschen.",
    ],
  ])("a cost bearer with %s", (_, childCount, poolNames, message) => {
    expect(deletionInUseError("costBearer", childCount, poolNames)).toBe(
      message,
    );
  });
});
