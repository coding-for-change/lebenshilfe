import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentMonthInBerlin } from "@/lib/dates";
import type { SerializedProfile } from "../serialize";

// The Schulbegleiter's page holds their own sick days, which an admin enters
// and corrects there (decided 2026-12-21). The Server Actions are mocks.
const listSickDays = vi.hoisted(() => vi.fn());
vi.mock("@/features/children/actions", () => ({
  listSickDaysForSchoolAssistantAction: listSickDays,
  createSickDayAsAdminAction: vi.fn(),
  updateSickDayAsAdminAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
  takeBackCorrectionAsAdminAction: vi.fn(),
}));
const updateSchoolAssistant = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({
  updateSchoolAssistantAction: updateSchoolAssistant,
}));
vi.mock("@/features/data-subject-export", () => ({
  DataSubjectExportButton: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const WEEKLY_HOURS_INVALID =
  "Die Stunden pro Woche müssen eine Zahl sein, z. B. 20 oder 12,5.";
const WEEKLY_HOURS_TOO_PRECISE =
  "Die Stunden pro Woche dürfen höchstens zwei Nachkommastellen haben, z. B. 7,25.";
const ZV_NOTE_REQUIRED =
  "Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist.";

import { SchoolAssistantDetailSheet } from "./school-assistant-detail-sheet";

const PROFILE: SerializedProfile = {
  id: "profile-1",
  userId: "user-1",
  email: "erika.beispiel@example.test",
  name: "Erika Beispiel",
  status: "ACCEPTED",
  leosOne: false,
  outlook: false,
  weeklyHours: null,
  zvNeuNachBescheid: false,
  zvNeuNote: null,
  introductionDay: null,
  pool: null,
  attendances: [],
};

function renderSheet(profile: SerializedProfile | null) {
  render(
    <SchoolAssistantDetailSheet
      profile={profile}
      open
      onOpenChange={() => {}}
      workshops={[]}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  listSickDays.mockResolvedValue({
    ok: true,
    data: { sickDays: [], handedOverMonths: [] },
  });
});

describe("SchoolAssistantDetailSheet", () => {
  it("shows the Schulbegleiter's sick days in a tab of their own", async () => {
    const user = userEvent.setup();
    renderSheet(PROFILE);

    // Not under the profile, nor loaded until the tab is opened.
    expect(
      screen.queryByRole("region", { name: "Krankheitstage" }),
    ).not.toBeInTheDocument();
    expect(listSickDays).not.toHaveBeenCalled();

    await user.click(screen.getByRole("tab", { name: "Krankheitstage" }));

    const sickDays = screen.getByRole("region", { name: "Krankheitstage" });
    expect(
      await within(sickDays).findByText(
        `Keine Krankheitstage im Jahr ${currentMonthInBerlin().year}.`,
      ),
    ).toBeInTheDocument();
    expect(listSickDays).toHaveBeenCalledWith(
      PROFILE.id,
      currentMonthInBerlin().year,
    );
    // Outside the profile's form: its buttons don't save the profile.
    expect(sickDays.closest("form")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Speichern" }),
    ).not.toBeInTheDocument();
  });

  // #436: a number field hands over an empty value for text it can't read,
  // which cleared the stored hours. Text that is not a number is refused.
  it("keeps the hours and says why when the text is not a number", async () => {
    const user = userEvent.setup();
    renderSheet({ ...PROFILE, weeklyHours: 20 });
    const hours = screen.getByLabelText("Stunden / Woche");

    await user.clear(hours);
    await user.type(hours, "2o");
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(updateSchoolAssistant).not.toHaveBeenCalled();
    expect(hours).toHaveValue("2o");
    expect(hours).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(WEEKLY_HOURS_INVALID)).toBeInTheDocument();
  });

  // A third decimal can't be stored exactly: "7,125" would be saved as 7,13.
  it("keeps the hours and asks for at most two decimals", async () => {
    const user = userEvent.setup();
    renderSheet({ ...PROFILE, weeklyHours: 20 });
    const hours = screen.getByLabelText("Stunden / Woche");

    await user.clear(hours);
    await user.type(hours, "7,125");
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(updateSchoolAssistant).not.toHaveBeenCalled();
    expect(hours).toHaveValue("7,125");
    expect(hours).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(WEEKLY_HOURS_TOO_PRECISE)).toBeInTheDocument();
  });

  it("asks for the note when ZV neu nach Bescheid is turned on without one", async () => {
    const user = userEvent.setup();
    renderSheet(PROFILE);

    await user.click(screen.getByLabelText(/ZV neu nach Bescheid/));
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(updateSchoolAssistant).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Notiz")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByText(ZV_NOTE_REQUIRED)).toBeInTheDocument();
  });

  it("shows no sick days without a profile", () => {
    renderSheet(null);

    expect(
      screen.queryByRole("region", { name: "Krankheitstage" }),
    ).not.toBeInTheDocument();
    expect(listSickDays).not.toHaveBeenCalled();
  });
});

// The page loads its data again while the details are open (AutoRefresh, once
// a minute and when the admin comes back). A workshop another admin created
// meanwhile shows up, and can be ticked and saved like the others, also while
// another change waits to be saved.
describe("SchoolAssistantDetailSheet: the page loads its data again", () => {
  const FIRST_AID = {
    id: "workshop-1",
    name: "Erste Hilfe",
    description: null,
  };
  const AUTISM = {
    id: "workshop-2",
    name: "Autismus Basics",
    description: null,
  };

  it("lets the admin tick a workshop that came with the new data, and saves it", async () => {
    updateSchoolAssistant.mockResolvedValue({
      ok: true,
      data: { success: true },
    });
    const user = userEvent.setup();
    const sheet = (workshops: (typeof FIRST_AID)[]) => (
      <SchoolAssistantDetailSheet
        profile={{ ...PROFILE }}
        open
        onOpenChange={() => {}}
        workshops={workshops}
      />
    );
    const view = render(sheet([FIRST_AID]));
    await user.type(screen.getByLabelText("Stunden / Woche"), "20");

    view.rerender(sheet([FIRST_AID, AUTISM]));
    const added = screen.getByRole("checkbox", { name: /Autismus Basics/ });
    await user.click(added);
    expect(added).toBeChecked();
    fireEvent.change(screen.getByLabelText("Teilnahmedatum"), {
      target: { value: "2026-11-20" },
    });
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(updateSchoolAssistant).toHaveBeenCalledWith(
      PROFILE.id,
      expect.objectContaining({
        weeklyHours: 20,
        workshops: [{ workshopId: "workshop-2", attendedOn: "2026-11-20" }],
      }),
    );
  });
});
