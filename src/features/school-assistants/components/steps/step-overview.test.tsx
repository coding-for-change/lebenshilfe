import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { WizardFormState, WorkshopOption } from "../wizard-types";
import { StepOverview } from "./step-overview";

const WORKSHOPS: WorkshopOption[] = [
  { id: "ws-1", name: "Erste Hilfe", description: null },
];

function form(dates: {
  introductionDay: string;
  attendedOn: string;
}): WizardFormState {
  return {
    name: "Testperson Eins",
    email: "sb@example.test",
    leosOne: false,
    outlook: false,
    weeklyHours: "",
    zvNeuNachBescheid: false,
    zvNeuNote: "",
    introductionDay: dates.introductionDay,
    workshops: [
      { workshopId: "ws-1", selected: true, attendedOn: dates.attendedOn },
    ],
  };
}

/** The value shown next to a label. */
const valueOf = (label: string) => screen.getByText(label).nextElementSibling;

describe("StepOverview", () => {
  it("shows the introduction day and the workshop's date", () => {
    render(
      <StepOverview
        value={form({
          introductionDay: "2026-12-01",
          attendedOn: "2026-11-30",
        })}
        workshops={WORKSHOPS}
      />,
    );

    expect(valueOf("Einführungstag")).toHaveTextContent("01.12.2026");
    expect(valueOf("Erste Hilfe")).toHaveTextContent("30.11.2026");
  });

  it("shows a dash for a date not given, or one that is not a whole date", () => {
    // A browser without a date picker lets any text through to the form.
    render(
      <StepOverview
        value={form({ introductionDay: "1.12.2026", attendedOn: "" })}
        workshops={WORKSHOPS}
      />,
    );

    expect(valueOf("Einführungstag")).toHaveTextContent("—");
    expect(valueOf("Erste Hilfe")).toHaveTextContent("—");
  });

  it("shows a year typed wrongly as it is, so it can be spotted", () => {
    // 202 for 2026. Saving refuses it ("Ungültiges Datum."); the summary
    // shows the date as typed (or as stored before that check), not a dash
    // that reads as "no date".
    render(
      <StepOverview
        value={form({
          introductionDay: "0202-09-01",
          attendedOn: "0202-11-30",
        })}
        workshops={WORKSHOPS}
      />,
    );

    expect(valueOf("Einführungstag")).toHaveTextContent("01.09.202");
    expect(valueOf("Erste Hilfe")).toHaveTextContent("30.11.202");
  });
});
