import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

// The Schulbegleiter page's wizard that creates a Schulbegleiter. The wizard's
// steps have tests of their own (school-assistant-wizard.test.tsx).

vi.mock("../actions", () => ({ createSchoolAssistantAction: vi.fn() }));
vi.mock("@/features/data-subject-export", () => ({
  DataSubjectExportButton: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SchoolAssistantsTable } from "./school-assistants-table";

// The wizard is mounted anew each time it opens (#538): nothing typed in an
// earlier opening stays, and it starts on its first step.
describe("SchoolAssistantsTable: the new-Schulbegleiter wizard", () => {
  const openWizard = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(
      screen.getAllByRole("button", {
        name: "Neuen Schulbegleiter anlegen",
      })[0],
    );

  it("starts empty, on its first step, each time it opens", async () => {
    const user = userEvent.setup();
    render(
      <SchoolAssistantsTable
        profiles={[]}
        workshops={[]}
      />,
    );

    await openWizard(user);
    let wizard = screen.getByRole("dialog");
    await user.type(within(wizard).getByLabelText(/^Name/), "Erika Beispiel");
    await user.type(
      within(wizard).getByLabelText(/^E-Mail/),
      "erika.beispiel@example.test",
    );
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    expect(
      within(wizard).getByRole("button", { name: "Zurück" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await openWizard(user);
    wizard = screen.getByRole("dialog");
    expect(within(wizard).getByLabelText(/^Name/)).toHaveValue("");
    expect(within(wizard).getByLabelText(/^E-Mail/)).toHaveValue("");
    expect(
      within(wizard).getByRole("button", { name: "Abbrechen" }),
    ).toBeVisible();
  });
});
