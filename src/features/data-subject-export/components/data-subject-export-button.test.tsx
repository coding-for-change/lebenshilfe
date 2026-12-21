import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../actions", () => ({
  exportChildDataAction: vi.fn(),
  exportPersonDataAction: vi.fn(),
}));

import { DataSubjectExportButton } from "./data-subject-export-button";

describe("DataSubjectExportButton", () => {
  it("asks in the Sie form to hand the file only to the person concerned", () => {
    render(
      <DataSubjectExportButton
        target={{ profileId: "p-1" }}
        subjectName="Anna"
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Datenauskunft exportieren" }),
    );

    expect(
      screen.getByText(/Geben Sie die Datei nur an die betroffene Person/),
    ).toBeInTheDocument();
  });
});
