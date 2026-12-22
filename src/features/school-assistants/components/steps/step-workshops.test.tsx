import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StepWorkshops } from "./step-workshops";

describe("StepWorkshops", () => {
  it("asks to choose the workshops in the Sie form", () => {
    render(
      <StepWorkshops
        value={{
          name: "",
          email: "",
          leosOne: false,
          outlook: false,
          weeklyHours: "",
          zvNeuNachBescheid: false,
          zvNeuNote: "",
          introductionDay: "",
          workshops: [],
        }}
        onChange={() => {}}
        errors={{}}
        workshops={[{ id: "ws-1", name: "Erste Hilfe", description: null }]}
      />,
    );

    expect(
      screen.getByText(
        "Wählen Sie die besuchten Workshops und geben Sie jeweils das Datum an.",
      ),
    ).toBeInTheDocument();
  });
});
