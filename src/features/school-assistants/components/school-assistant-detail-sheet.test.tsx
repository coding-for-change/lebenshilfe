import { render, screen, within } from "@testing-library/react";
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
vi.mock("../actions", () => ({ updateSchoolAssistantAction: vi.fn() }));
vi.mock("@/features/data-subject-export", () => ({
  DataSubjectExportButton: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
  it("shows the Schulbegleiter's sick days below the profile", async () => {
    renderSheet(PROFILE);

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
  });

  it("shows no sick days without a profile", () => {
    renderSheet(null);

    expect(
      screen.queryByRole("region", { name: "Krankheitstage" }),
    ).not.toBeInTheDocument();
    expect(listSickDays).not.toHaveBeenCalled();
  });
});
