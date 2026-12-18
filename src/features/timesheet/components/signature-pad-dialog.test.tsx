import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("SignaturePadDialog date under the signature line", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The date is Berlin's, whatever time zone the device (or the test run) is
  // in: 23:30 UTC on 30 November is 00:30 on 1 December in Berlin.
  it("shows the new day from midnight in Berlin", () => {
    openAt("2026-11-30T23:30:00.000Z");

    expect(screen.getByText("× 01.12.2026")).toBeInTheDocument();
  });

  it("shows the previous day until midnight in Berlin", () => {
    openAt("2026-11-30T22:30:00.000Z");

    expect(screen.getByText("× 30.11.2026")).toBeInTheDocument();
  });
});
