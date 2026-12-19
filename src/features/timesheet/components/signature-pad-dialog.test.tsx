import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../tests/time-zone";
import { SignaturePadDialog } from "./signature-pad-dialog";

function openAt(now: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  render(
    <SignaturePadDialog
      open
      onOpenChange={() => {}}
      title="Eintrag unterschreiben"
      signerLabel="Testperson Eins"
      onConfirm={() => {}}
    />,
  );
}

it("gives the drawing surface a test id, since a canvas has no accessible role or name", () => {
  render(
    <SignaturePadDialog
      open
      onOpenChange={vi.fn()}
      title="Einträge bestätigen"
      signerLabel="Unterschrift der Schulbegleitung"
      onConfirm={vi.fn()}
    />,
  );

  expect(screen.getByTestId("signature-canvas").tagName).toBe("CANVAS");
});

// The date is Berlin's, whatever time zone the device is in. The tests set
// zones far from Berlin, so they don't pass by chance on a machine set to
// German time: 23:30 UTC on 30 November is 00:30 on 1 December in Berlin.
describe.each(NON_BERLIN_TIME_ZONES)(
  "SignaturePadDialog date under the signature line, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows the new day from midnight in Berlin", () => {
      openAt("2026-11-30T23:30:00.000Z");

      expect(screen.getByText("× 01.12.2026")).toBeInTheDocument();
    });

    it("shows the previous day until midnight in Berlin", () => {
      openAt("2026-11-30T22:30:00.000Z");

      expect(screen.getByText("× 30.11.2026")).toBeInTheDocument();
    });
  },
);
