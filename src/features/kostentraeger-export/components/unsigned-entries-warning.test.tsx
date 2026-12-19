import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { runInTimeZone } from "../../../../tests/time-zone";
import { UnsignedEntriesWarning } from "./unsigned-entries-warning";

// German time is east of UTC: a date read as local midnight there is still the
// day before in UTC, so a wrong date shows up here first.
describe("UnsignedEntriesWarning on a device set to German time", () => {
  runInTimeZone("Europe/Berlin");

  it("lists each unsigned entry on its own day", () => {
    render(
      <UnsignedEntriesWarning
        entries={[
          {
            date: "2026-12-01",
            schulbegleiterName: "Testperson Eins",
            startTime: "08:00",
            endTime: "12:00",
            type: "WORK",
            isCorrection: true,
          },
        ]}
        busy={false}
        onBack={() => {}}
        onExportWithout={() => {}}
      />,
    );

    expect(screen.getByText("Di., 01.12. · 08:00–12:00")).toBeVisible();
  });
});
