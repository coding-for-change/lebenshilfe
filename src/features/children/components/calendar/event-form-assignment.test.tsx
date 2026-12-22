import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";

// The Zuweisung form of the week calendar's create popover. It saves the
// picked Schulbegleiter for the column's weekday and the dragged times. It has
// no Tandem checkbox any more (#453): two Schulbegleiter with one child are two
// Zuweisungen, one each.

const createAssignment = vi.hoisted(() =>
  vi.fn<
    (input: {
      childId: string;
      profileId: string;
      weekday: number;
      startTime: string;
      endTime: string;
    }) => Promise<ActionResult<{ success: true }>>
  >(),
);
vi.mock("../../actions", () => ({ createAssignmentAction: createAssignment }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { EventFormAssignment } from "./event-form-assignment";
import type { SchoolAssistantOption } from "./school-assistant-combobox";

const SCHOOL_ASSISTANTS: SchoolAssistantOption[] = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
];

function renderForm(schoolAssistantOptions = SCHOOL_ASSISTANTS) {
  const onSaved = vi.fn();
  const user = userEvent.setup();
  render(
    <EventFormAssignment
      childId="child-1"
      weekday={2}
      startHour={8}
      endHour={12.5}
      schoolAssistantOptions={schoolAssistantOptions}
      subtitle="Mi · 08:00 – 12:30"
      onSaved={onSaved}
      onCancel={() => {}}
    />,
  );
  return { user, onSaved };
}

beforeEach(() => {
  vi.clearAllMocks();
  createAssignment.mockResolvedValue({ ok: true, data: { success: true } });
});

describe("EventFormAssignment", () => {
  it("asks for the times and the Schulbegleiter, with no Tandem checkbox (#453)", () => {
    renderForm();

    expect(screen.getByText("Neue Zuweisung")).toBeInTheDocument();
    expect(screen.getByLabelText("Von")).toHaveValue("08:00");
    expect(screen.getByLabelText("Bis")).toHaveValue("12:30");
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/Tandem/)).toBeNull();
  });

  it("saves the picked Schulbegleiter for the weekday and times, and nothing else", async () => {
    const { user, onSaved } = renderForm();

    await user.click(screen.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: "Testperson Zwei" }),
    );
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(createAssignment).toHaveBeenCalledTimes(1);
    expect(createAssignment).toHaveBeenCalledWith({
      childId: "child-1",
      profileId: "profile-2",
      weekday: 2,
      startTime: "08:00",
      endTime: "12:30",
    });
    expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.");
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  // Decided 2026-12-22: the Schulbegleiter field starts empty, so nobody is
  // assigned just for being first in the list.
  it("starts with no Schulbegleiter picked, refuses to save until one is chosen, then saves the choice", async () => {
    const { user, onSaved } = renderForm();

    const field = screen.getByRole("combobox");
    expect(field).toHaveTextContent("Schulbegleiter wählen…");
    expect(field).not.toHaveTextContent("Testperson Eins");
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(
      screen.getByText("Bitte Schulbegleiter wählen."),
    ).toBeInTheDocument();
    expect(createAssignment).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    await user.click(field);
    await user.click(
      await screen.findByRole("option", { name: "Testperson Eins" }),
    );
    expect(field).toHaveTextContent("Testperson Eins");
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(createAssignment).toHaveBeenCalledTimes(1);
    expect(createAssignment).toHaveBeenCalledWith({
      childId: "child-1",
      profileId: "profile-1",
      weekday: 2,
      startTime: "08:00",
      endTime: "12:30",
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  // Decided 2026-12-22: only the Historie's new entry offers a Schulbegleiter
  // whose invitation is open disabled; a Zuweisung can be planned for them.
  it("lets the admin pick a Schulbegleiter whose invitation is open", async () => {
    const { user } = renderForm([
      ...SCHOOL_ASSISTANTS,
      { id: "profile-3", name: "Testperson Drei", invitationOpen: true },
    ]);

    await user.click(screen.getByRole("combobox"));
    const invited = await screen.findByRole("option", {
      name: "Testperson Drei",
    });
    expect(invited).not.toHaveAttribute("aria-disabled", "true");
    await user.click(invited);
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(createAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "profile-3" }),
    );
  });
});
