import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SerializedChild } from "../serialize";

// The child's detail sheet asks what to do with unsaved changes when it is
// closed ("Ungespeicherte Änderungen"). Its "Speichern" saves through the
// same editor as the tab's own "Speichern". The Server Actions are mocks.
const updateChild = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({ updateChildAction: updateChild }));
vi.mock("@/features/data-subject-export", () => ({
  DataSubjectExportButton: () => null,
}));
vi.mock("@/features/schools", () => ({ SchoolSelect: () => null }));
vi.mock("@/features/cost-bearers", () => ({ CostBearerCombobox: () => null }));
vi.mock("./tabs/tab-history", () => ({ TabHistory: () => null }));
vi.mock("./tabs/tab-calendar", () => ({ TabCalendar: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { ChildDetailSheet } from "./child-detail-sheet";

const NOT_A_NUMBER =
  "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.";

const MIA: SerializedChild = {
  id: "child-1",
  firstName: "Mia",
  lastName: "Beispiel",
  leosOne: false,
  bescheid: null,
  sbIb: null,
  approvedDirectHours: 80,
  approvedIndirectHours: 4.5,
  vorviertelstunde: false,
  nachviertelstunde: false,
  ausflugSchullandheim: false,
  schweigepflichtsentbindung: false,
  bemerkung: null,
  school: null,
  costBearer: null,
  pool: null,
  assignmentSources: [],
  schedulePlans: [],
  scheduleDays: [],
  absences: [],
  vertretungen: [],
};

function renderSheet() {
  const onOpenChange = vi.fn();
  render(
    <ChildDetailSheet
      child={MIA}
      open
      onOpenChange={onOpenChange}
      costBearerOptions={[]}
      schoolAssistantOptions={[]}
      onCostBearerCreated={() => {}}
      schoolOptions={[]}
      onSchoolCreated={() => {}}
    />,
  );
  return { onOpenChange };
}

beforeEach(() => {
  vi.clearAllMocks();
  updateChild.mockResolvedValue({ ok: true, data: { success: true } });
});

describe("ChildDetailSheet: closing with unsaved hours", () => {
  // #577: the dialog's "Speichern" skipped the browser's check of the number
  // field, which handed over an empty value for "--80": the stored hours
  // were cleared and "Änderungen gespeichert." shown.
  it("refuses hours it can't read, sends nothing, and keeps the sheet open", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderSheet();
    const hours = screen.getByLabelText(/Genehmigte direkte Leistung/);

    await user.clear(hours);
    await user.type(hours, "--80");
    await user.keyboard("{Escape}");
    const dialog = await screen.findByRole("dialog", {
      name: "Ungespeicherte Änderungen",
    });
    await user.click(within(dialog).getByRole("button", { name: "Speichern" }));

    expect(updateChild).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(NOT_A_NUMBER);
    expect(toast.success).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(hours).toHaveValue("--80");
  });

  it("saves hours it can read, with a decimal comma, and closes", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderSheet();
    const hours = screen.getByLabelText(/Genehmigte direkte Leistung/);

    await user.clear(hours);
    await user.type(hours, "80,5");
    await user.keyboard("{Escape}");
    const dialog = await screen.findByRole("dialog", {
      name: "Ungespeicherte Änderungen",
    });
    await user.click(within(dialog).getByRole("button", { name: "Speichern" }));

    expect(updateChild).toHaveBeenCalledExactlyOnceWith(MIA.id, {
      approvedDirectHours: 80.5,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("refuses the same through the tab's own Speichern", async () => {
    const user = userEvent.setup();
    renderSheet();
    const hours = screen.getByLabelText(/Genehmigte direkte Leistung/);

    await user.clear(hours);
    await user.type(hours, "--80");
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(updateChild).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(NOT_A_NUMBER);
  });
});
