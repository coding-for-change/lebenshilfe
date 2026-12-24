import { describe, expect, it } from "vitest";
import { isOpenCorrection } from "./open-correction";

// The rule both features ask: only an admin's live, unsigned correction of a
// signed entry waits for the Schulbegleiter. tests/db/take-back-correction.test.ts
// builds the same states through the app, and checks that the history and the
// database condition (OPEN_CORRECTION) agree with this.

describe("isOpenCorrection", () => {
  it.each([
    {
      what: "an admin's correction that waits for the Schulbegleiter",
      entry: {
        deleted: false,
        replacesEventId: "original",
        signatureKey: null,
      },
      open: true,
    },
    {
      what: "a correction the Schulbegleiter confirmed",
      entry: {
        deleted: false,
        replacesEventId: "original",
        signatureKey: "signatures/confirmed.png",
      },
      open: false,
    },
    {
      what: "a correction an admin took back",
      entry: { deleted: true, replacesEventId: "original", signatureKey: null },
      open: false,
    },
    {
      what: "a correction the Schulbegleiter rejected",
      entry: { deleted: true, replacesEventId: "original", signatureKey: null },
      open: false,
    },
    {
      what: "an entry an admin made, never signed",
      entry: { deleted: false, replacesEventId: null, signatureKey: null },
      open: false,
    },
    {
      what: "a signed original a correction replaced (deleted)",
      entry: {
        deleted: true,
        replacesEventId: null,
        signatureKey: "signatures/original.png",
      },
      open: false,
    },
    {
      what: "the Schulbegleiter's own signed entry",
      entry: {
        deleted: false,
        replacesEventId: null,
        signatureKey: "signatures/own.png",
      },
      open: false,
    },
  ])("$what: $open", ({ entry, open }) => {
    expect(isOpenCorrection(entry)).toBe(open);
  });
});
