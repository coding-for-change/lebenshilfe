import { screen, within } from "@testing-library/react";
import { renderWithConfig } from "../../../../tests/config";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SerializedSchool } from "../serialize";

// A school without a holiday plan (#424): direct work is refused on the
// holidays of the plan of the child's school, and the app knows no holidays
// of its own. So for a school without a plan nothing is refused, and the
// admin is warned where schools are managed.

// The Server Actions the page calls, and the address lookup, which needs
// Google Maps: neither is part of this.
vi.mock("../actions", () => ({
  createSchoolAction: vi.fn(),
  updateSchoolAction: vi.fn(),
  deleteSchoolAction: vi.fn(),
  assignHolidayPlanAction: vi.fn(),
}));
vi.mock("@/features/holiday-plans/actions", () => ({
  createHolidayPlanAction: vi.fn(),
  updateHolidayPlanAction: vi.fn(),
  deleteHolidayPlanAction: vi.fn(),
  addHolidayEntryAction: vi.fn(),
  updateHolidayEntryAction: vi.fn(),
  deleteHolidayEntryAction: vi.fn(),
}));
vi.mock("./school-autocomplete", () => ({ SchoolAutocomplete: () => null }));
vi.mock("./school-preview", () => ({ SchoolPreview: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SchoolsTable } from "./schools-table";

const WARNING = "Für diese Schule ist kein Ferienplan hinterlegt.";

const NORD_PLAN = {
  id: "plan-nord",
  name: "Ferienplan Nord",
  schoolCount: 1,
  holidays: [
    {
      id: "autumn",
      name: "Herbstferien",
      startDate: "2026-10-19",
      endDate: "2026-10-30",
    },
  ],
} as const;

function school(
  id: string,
  name: string,
  holidayPlan: SerializedSchool["holidayPlan"],
): SerializedSchool {
  return {
    id,
    name,
    address: null,
    placeId: null,
    lat: null,
    lng: null,
    childrenCount: 2,
    poolNames: [],
    holidayPlan,
  };
}

const DEICH = school("school-deich", "Schule am Deich", {
  id: NORD_PLAN.id,
  name: NORD_PLAN.name,
  holidays: [...NORD_PLAN.holidays],
});
const BERG = school("school-berg", "Schule am Berg", null);

function showSchools() {
  renderWithConfig(
    <SchoolsTable
      schools={[DEICH, BERG]}
      holidayPlans={[{ ...NORD_PLAN, holidays: [...NORD_PLAN.holidays] }]}
    />,
  );
}

const row = (name: string) =>
  screen.getByRole("row", { name: new RegExp(name) });

describe("SchoolsTable: a school without a holiday plan", () => {
  it("warns in the school's row, and not in the row of a school with a plan", () => {
    showSchools();

    const berg = row("Schule am Berg");
    expect(within(berg).getByText("Kein Ferienplan")).toBeVisible();
    expect(within(berg).getByText(WARNING)).toBeInTheDocument();
    const deich = row("Schule am Deich");
    expect(within(deich).getByText("Ferienplan Nord")).toBeVisible();
    expect(within(deich).queryByText("Kein Ferienplan")).toBeNull();
    expect(within(deich).queryByText(WARNING)).toBeNull();
  });

  it("warns in the school's details, and says what it means", async () => {
    const user = userEvent.setup();
    showSchools();

    await user.click(within(row("Schule am Berg")).getByText("Schule am Berg"));

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText(WARNING)).toBeVisible();
    expect(
      within(sheet).getByText(
        "Für ihre Kinder kann dann auch an Ferien- und Feiertagen direkte Arbeit erfasst werden.",
      ),
    ).toBeVisible();
  });

  it("shows the plan's holidays, and no warning, for a school with a plan", async () => {
    const user = userEvent.setup();
    showSchools();

    await user.click(
      within(row("Schule am Deich")).getByText("Schule am Deich"),
    );

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Herbstferien")).toBeVisible();
    expect(within(sheet).queryByText(WARNING)).toBeNull();
  });
});

// The wizard is mounted anew each time it opens (#538): nothing typed in an
// earlier opening stays, and it starts on its first step.
describe("SchoolsTable: the new-school wizard", () => {
  const openWizard = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole("button", { name: "Neue Schule anlegen" }));

  it("starts empty, on its first step, each time it opens", async () => {
    const user = userEvent.setup();
    showSchools();

    await openWizard(user);
    let wizard = screen.getByRole("dialog");
    await user.type(within(wizard).getByLabelText("Name"), "Schule am Hafen");
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    expect(
      within(wizard).getByRole("button", { name: "Zurück" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await openWizard(user);
    wizard = screen.getByRole("dialog");
    expect(within(wizard).getByLabelText("Name")).toHaveValue("");
    expect(
      within(wizard).getByRole("button", { name: "Abbrechen" }),
    ).toBeVisible();
  });

  it("opens again without the error of the last opening", async () => {
    const user = userEvent.setup();
    showSchools();

    await openWizard(user);
    let wizard = screen.getByRole("dialog");
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    expect(within(wizard).getByText("Schulname fehlt.")).toBeVisible();
    await user.click(within(wizard).getByRole("button", { name: "Abbrechen" }));

    await openWizard(user);
    wizard = screen.getByRole("dialog");
    expect(within(wizard).queryByText("Schulname fehlt.")).toBeNull();
    expect(within(wizard).getByLabelText("Name")).not.toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });
});
