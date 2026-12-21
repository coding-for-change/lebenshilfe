import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { blockOn, type ChangeScope, type PlanBlock } from "@/lib/block-plan";
import type { IsoDate } from "@/lib/dates";
import type { SerializedAbsence, SerializedPlan } from "../../serialize";

// The "+" menu and the chips in a day of the admin week calendar (#516): the
// child's sick day, and one person for every block of the day
// ("Schulbegleitung für den Tag") with the question from when it applies.
// The calendar passes the day's date (week-calendar.test.tsx checks which
// one, also around a change of summer time); this section saves exactly
// that, shows a refusal where the admin is looking, and saves nothing when
// the admin goes back or closes the menu.

type Ok = ActionResult<{ success: true }>;
const ok: Ok = { ok: true, data: { success: true } };

const actions = vi.hoisted(() => ({
  setDayCoverAction:
    vi.fn<
      (input: {
        childId: string;
        date: string;
        profileIds: string[];
        scope: ChangeScope;
      }) => Promise<Ok>
    >(),
  saveAbsenceAction:
    vi.fn<
      (input: {
        childId: string;
        date: string;
        note: string | null;
      }) => Promise<Ok>
    >(),
  deleteAbsenceAction: vi.fn<(id: string) => Promise<Ok>>(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { DayQuickAddSection } from "./day-quick-add";

const CHILD_ID = "child-1";
// Thursday 22 Oct 2026.
const DATE = "2026-10-22";
const ADD = "Schulbegleitung oder Krankheit hinzufügen";
const SCHOOL_ASSISTANTS = [
  { id: "profile-1", name: "Testperson Eins" },
  // Has handed over October 2026.
  {
    id: "profile-2",
    name: "Testperson Zwei",
    handedOverUntil: "2026-10-31" as IsoDate,
  },
];

/** Thursday's two blocks, the morning one with Testperson Eins. */
const BLOCKS: PlanBlock[] = [
  {
    id: "morning",
    childId: CHILD_ID,
    weekday: 3,
    versions: [
      {
        validFrom: null,
        validUntil: null,
        startTime: "08:00",
        endTime: "12:00",
      },
    ],
    covers: [{ profileId: "profile-1", validFrom: null, validUntil: null }],
    exceptions: [],
  },
  {
    id: "afternoon",
    childId: CHILD_ID,
    weekday: 3,
    versions: [
      {
        validFrom: null,
        validUntil: null,
        startTime: "13:00",
        endTime: "15:00",
      },
    ],
    covers: [],
    exceptions: [],
  },
];
const PLAN: SerializedPlan = {
  blocks: BLOCKS,
  people: {
    "profile-1": { name: "Testperson Eins", userId: "user-1" },
  },
};

function renderDay(
  data: { absence?: SerializedAbsence | null; blocks?: PlanBlock[] } = {},
) {
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const blocks = data.blocks ?? BLOCKS;
  render(
    <DayQuickAddSection
      isoDate={DATE}
      childId={CHILD_ID}
      absence={data.absence ?? null}
      dayBlocks={blocks.map((b) => blockOn(b, DATE)!)}
      plan={{ ...PLAN, blocks }}
      schoolAssistantOptions={SCHOOL_ASSISTANTS}
      onChanged={onChanged}
    />,
  );
  return { user, onChanged };
}

/** Opens the "+" menu and picks a kind of entry. */
async function choose(
  user: ReturnType<typeof userEvent.setup>,
  kind: "Schulbegleitung für den Tag" | "Krankheit",
) {
  await user.click(screen.getByRole("button", { name: ADD }));
  await user.click(await screen.findByRole("button", { name: kind }));
}

/** Picks a Schulbegleiter in the open dialog's combobox. */
async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name }));
}

/** The remove button of the chip that shows `label`. */
function removeButton(label: string) {
  return within(screen.getByText(label).parentElement!).getByRole("button", {
    name: "Entfernen",
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-04T09:00:00Z") });
  vi.clearAllMocks();
  for (const action of Object.values(actions)) {
    (action as (typeof actions)["deleteAbsenceAction"]).mockResolvedValue(ok);
  }
});

describe("DayQuickAddSection", () => {
  describe("Schulbegleitung für den Tag", () => {
    it("gives every block of the day the picked people, for all weeks", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Schulbegleitung für den Tag");
      const dialog = within(
        await screen.findByRole("dialog", {
          name: "Schulbegleitung für den Tag",
        }),
      );
      expect(
        dialog.getByText("Donnerstag, 22.10.2026 · 2 Blöcke"),
      ).toBeInTheDocument();
      expect(
        dialog.getByText(
          /Gilt für jeden Block des Tages: 08:00–12:00, 13:00–15:00/,
        ),
      ).toBeInTheDocument();
      // It starts with the people of the day's blocks.
      expect(dialog.getByText("Testperson Eins")).toBeInTheDocument();
      await user.click(dialog.getByRole("radio", { name: "Für alle Wochen" }));
      await user.click(dialog.getByRole("button", { name: "Speichern" }));

      expect(actions.setDayCoverAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        date: DATE,
        profileIds: ["profile-1"],
        scope: { kind: "always" },
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith(
        "Schulbegleitung gespeichert.",
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("says from when a change may apply when someone has handed over a month", async () => {
      const { user } = renderDay();

      await choose(user, "Schulbegleitung für den Tag");
      const dialog = within(await screen.findByRole("dialog"));
      await pick(user, "Testperson Zwei");

      // "Ab" starts with today, 4 November: after October, fine.
      expect(dialog.getByLabelText("Ab Datum")).toHaveValue("2026-11-04");
      expect(dialog.queryByRole("alert")).toBeNull();

      await user.click(dialog.getByRole("radio", { name: "Für alle Wochen" }));
      expect(
        dialog.getByText(
          "Gilt ab dem 01.11.2026: Oktober 2026 ist bereits an die Lehrkraft übergeben.",
        ),
      ).toBeInTheDocument();

      await user.click(
        dialog.getByRole("radio", { name: /Nur an diesem Tag/ }),
      );
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "Nicht mehr möglich: Oktober 2026 ist bereits an die Lehrkraft übergeben.",
      );

      await user.click(dialog.getByRole("radio", { name: /^Ab/ }));
      fireEvent.change(dialog.getByLabelText("Ab Datum"), {
        target: { value: "2026-10-19" },
      });
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "Frühestens ab dem 01.11.2026: Oktober 2026 ist bereits an die Lehrkraft übergeben.",
      );
    });

    it("keeps the dialog open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay();
      actions.setDayCoverAction.mockResolvedValueOnce({
        ok: false,
        error: "Eine Vertretung ist eine Person pro Block.",
      });

      await choose(user, "Schulbegleitung für den Tag");
      const dialog = within(await screen.findByRole("dialog"));
      await user.click(
        dialog.getByRole("button", { name: "Testperson Eins entfernen" }),
      );
      expect(dialog.getByText("nicht besetzt")).toBeInTheDocument();
      await user.click(dialog.getByRole("button", { name: "Speichern" }));

      expect(
        await dialog.findByText("Eine Vertretung ist eine Person pro Block."),
      ).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
      await user.click(dialog.getByRole("button", { name: "Abbrechen" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });
  });

  describe("sick day", () => {
    it("saves the day's date with the trimmed note", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Krankheit");
      await user.type(
        screen.getByPlaceholderText("Notiz (optional)…"),
        "  Arzttermin  ",
      );
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        date: DATE,
        note: "Arzttermin",
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag gespeichert.");
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay();
      actions.saveAbsenceAction.mockResolvedValueOnce({
        ok: false,
        error: "Kind nicht gefunden.",
      });

      await choose(user, "Krankheit");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText("Kind nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Krankheitstag")).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
    });
  });

  it("saves nothing when the admin goes back or closes the menu, and opens it again at the choice", async () => {
    const { user, onChanged } = renderDay();

    await choose(user, "Krankheit");
    await user.type(screen.getByPlaceholderText("Notiz (optional)…"), "Test");
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(
      screen.getByRole("button", { name: "Schulbegleitung für den Tag" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Krankheit" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Krankheitstag")).toBeNull());

    await user.click(screen.getByRole("button", { name: ADD }));
    expect(
      await screen.findByRole("button", { name: "Krankheit" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Krankheitstag")).toBeNull();

    for (const action of Object.values(actions)) {
      expect(action).not.toHaveBeenCalled();
    }
    expect(onChanged).not.toHaveBeenCalled();
  });

  describe("removing a sick day", () => {
    const absence: SerializedAbsence = {
      id: "absence-1",
      date: DATE,
      note: null,
    };

    it("removes it by its id", async () => {
      const { user, onChanged } = renderDay({ absence });

      await user.click(removeButton("Krank"));

      expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1");
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag entfernt.");
    });

    it("shows the server's refusal and reports no change", async () => {
      const { user, onChanged } = renderDay({ absence });
      actions.deleteAbsenceAction.mockResolvedValueOnce({
        ok: false,
        error: "Schon gelöscht.",
      });

      await user.click(removeButton("Krank"));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Schon gelöscht."),
      );
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });
  });
});
