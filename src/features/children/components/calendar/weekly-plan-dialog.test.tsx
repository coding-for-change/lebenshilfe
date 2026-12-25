import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { PlanVersion } from "@/lib/schedule";
import type { PlanChangeUnconfirmed } from "../../emptied-vertretungen";
import { weekVersions } from "../../../../../tests/plan-versions";

// The "Wochenstundenplan" window of the child calendar: the blocks per
// weekday that apply to every week from "Gültig ab" on.

type Ok = ActionResult<{ success: true } | PlanChangeUnconfirmed>;
const actions = vi.hoisted(() => ({
  saveWeeklyPlanAction:
    vi.fn<
      (input: {
        childId: string;
        validFrom: string;
        blocks: { weekday: number; startTime: string; endTime: string }[];
      }) => Promise<Ok>
    >(),
  listPlanVersionsFromAction:
    vi.fn<
      (
        childId: string,
        validFrom: string,
      ) => Promise<ActionResult<{ weekday: number; validFrom: string }[]>>
    >(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { WeeklyPlanDialog } from "./weekly-plan-dialog";
import { PAST_START_HINT } from "./past-start-hint";

const block = (id: string, weekday: number, start: string, end: string) => ({
  id,
  weekday,
  startTime: start,
  endTime: end,
});

// Since 1 Sep 2026: Monday 08–12, Tuesday 08–13. From 1 Feb 2027: Monday
// 09–11 and Saturday 09–10.
const SEPTEMBER = weekVersions("sep", "2026-09-01", [
  block("a", 0, "08:00", "12:00"),
  block("b", 1, "08:00", "13:00"),
]);
const FEBRUARY = weekVersions("feb", "2027-02-01", [
  block("c", 0, "09:00", "11:00"),
  block("d", 5, "09:00", "10:00"),
]);

function renderDialog(versions: PlanVersion[] = [...SEPTEMBER, ...FEBRUARY]) {
  const onSaved = vi.fn();
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  render(
    <WeeklyPlanDialog
      open
      onOpenChange={onOpenChange}
      childId="child-1"
      childLabel="Lena Fischer"
      versions={versions}
      onSaved={onSaved}
    />,
  );
  return { user, onSaved, onOpenChange };
}

const times = (day: string) =>
  screen
    .queryAllByLabelText(new RegExp(`^${day} (Beginn|Ende)$`))
    .map((input) => (input as HTMLInputElement).value);

/** The "+ Block" button of a weekday (Monday = 0). */
const addButton = (weekday: number) =>
  screen.getAllByRole("button", { name: "Block" })[weekday];

beforeEach(() => {
  vi.clearAllMocks();
  // Tuesday 1 December 2026, 10:00 in Berlin.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T09:00:00Z") });
  actions.saveWeeklyPlanAction.mockResolvedValue({
    ok: true,
    data: { success: true },
  });
  actions.listPlanVersionsFromAction.mockResolvedValue({ ok: true, data: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WeeklyPlanDialog", () => {
  it("opens on today with the plan in effect today", () => {
    renderDialog();

    const validFrom = screen.getByLabelText("Gültig ab");
    expect(validFrom).toHaveValue("2026-12-01");
    expect(screen.queryByText(PAST_START_HINT)).not.toBeInTheDocument();
    expect(
      screen.getByText(/Aktueller Plan gilt seit 01\.09\.2026/),
    ).toBeInTheDocument();
    expect(times("Montag")).toEqual(["08:00", "12:00"]);
    expect(times("Dienstag")).toEqual(["08:00", "13:00"]);
    expect(times("Mittwoch")).toEqual([]);
    // No weekend blocks today: Saturday and Sunday stay folded away.
    expect(times("Samstag")).toEqual([]);
    expect(
      screen.getByRole("button", { name: "Samstag und Sonntag anzeigen" }),
    ).toBeInTheDocument();
  });

  it("starts on a past date too, and says what that changes", async () => {
    const { user } = renderDialog();

    fireEvent.change(screen.getByLabelText("Gültig ab"), {
      target: { value: "2026-11-02" },
    });
    expect(screen.getByText(PAST_START_HINT)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.saveWeeklyPlanAction).toHaveBeenCalledWith(
      expect.objectContaining({ validFrom: "2026-11-02" }),
    );
  });

  it("keeps an edited weekday when the date changes, and takes the others from the plan then", async () => {
    // The Tuesday changes on 15 January, in between.
    const tuesday: PlanVersion = {
      id: "jan-1",
      weekday: 1,
      validFrom: "2027-01-15",
      blocks: [block("t", 1, "10:00", "14:00")],
    };
    const { user } = renderDialog([...SEPTEMBER, tuesday]);

    fireEvent.change(screen.getByLabelText("Montag Beginn"), {
      target: { value: "07:30" },
    });
    fireEvent.change(screen.getByLabelText("Gültig ab"), {
      target: { value: "2027-02-01" },
    });
    expect(times("Montag")).toEqual(["07:30", "12:00"]);
    expect(times("Dienstag")).toEqual(["10:00", "14:00"]);
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.saveWeeklyPlanAction).toHaveBeenCalledWith(
      expect.objectContaining({
        validFrom: "2027-02-01",
        blocks: [{ weekday: 0, startTime: "07:30", endTime: "12:00" }],
      }),
    );
  });

  it("saves the weekdays edited here from the chosen date on, and no others", async () => {
    const { user, onSaved, onOpenChange } = renderDialog();

    fireEvent.change(screen.getByLabelText("Montag Beginn"), {
      target: { value: "07:30" },
    });

    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.saveWeeklyPlanAction).toHaveBeenCalledWith({
      childId: "child-1",
      validFrom: "2026-12-01",
      // Not the Tuesday: another admin may have changed it meanwhile.
      weekdays: [0],
      blocks: [{ weekday: 0, startTime: "07:30", endTime: "12:00" }],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toast.success).toHaveBeenCalledWith(
      "Wochenstundenplan gespeichert.",
      { description: "Gilt ab 01.12.2026 für alle Wochen." },
    );
  });

  it("keeps the other weekdays' lessons when the date is before the child's first Stundenplan", async () => {
    const { user } = renderDialog(FEBRUARY);
    // The window shows February's lessons. The server writes all weekdays
    // here, so what it isn't sent would be emptied.
    fireEvent.change(screen.getByLabelText("Montag Beginn"), {
      target: { value: "08:30" },
    });

    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.saveWeeklyPlanAction).toHaveBeenCalledWith({
      childId: "child-1",
      validFrom: "2026-12-01",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      blocks: [
        { weekday: 0, startTime: "08:30", endTime: "11:00" },
        { weekday: 5, startTime: "09:00", endTime: "10:00" },
      ],
    });
  });

  it("stays open and unsaved when the admin doesn't want to empty a Vertretung", async () => {
    actions.saveWeeklyPlanAction.mockResolvedValue({
      ok: true,
      data: {
        success: false,
        emptied: [
          {
            date: "2026-12-07",
            replacedName: "Anna Adler",
            substituteName: "Clara Klein",
          },
        ],
      },
    });
    const { user, onSaved, onOpenChange } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Speichern" }));

    const question = await screen.findByRole("dialog", {
      name: "Trotzdem speichern?",
    });
    expect(question).toHaveTextContent(
      "07.12.2026: Clara Klein für Anna Adler",
    );
    await user.click(
      within(question).getByRole("button", { name: "Abbrechen" }),
    );
    expect(actions.saveWeeklyPlanAction).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });

  it("adds a block after the day's last one, 45 minutes long, and a first block 08:00–13:00", async () => {
    const { user } = renderDialog();

    await user.click(addButton(0));
    expect(times("Montag")).toEqual(["08:00", "12:00", "12:00", "12:45"]);

    await user.click(addButton(2));
    expect(times("Mittwoch")).toEqual(["08:00", "13:00"]);
  });

  it("removes a block and changes times before saving", async () => {
    const { user } = renderDialog();

    const [, tuesdayEnd] = screen.getAllByLabelText(/^Dienstag (Beginn|Ende)$/);
    fireEvent.change(tuesdayEnd, { target: { value: "11:30" } });
    const [removeMonday] = screen.getAllByRole("button", {
      name: "Block entfernen",
    });
    await user.click(removeMonday);
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.saveWeeklyPlanAction).toHaveBeenCalledWith(
      expect.objectContaining({
        blocks: [{ weekday: 1, startTime: "08:00", endTime: "11:30" }],
      }),
    );
  });

  it("shows the plan in effect on a new date, except for a weekday that was changed", async () => {
    const { user } = renderDialog();

    fireEvent.change(screen.getByLabelText("Gültig ab"), {
      target: { value: "2027-02-01" },
    });
    expect(times("Montag")).toEqual(["09:00", "11:00"]);
    expect(times("Dienstag")).toEqual([]);
    // The February plan has a Saturday block, so the weekend unfolds.
    expect(times("Samstag")).toEqual(["09:00", "10:00"]);

    // A changed weekday keeps its changes on another date; the others follow.
    await user.click(addButton(2));
    fireEvent.change(screen.getByLabelText("Gültig ab"), {
      target: { value: "2026-12-07" },
    });
    expect(times("Montag")).toEqual(["08:00", "12:00"]);
    expect(times("Mittwoch")).toEqual(["08:00", "13:00"]);
  });

  it("says which later plans a save replaces: only those of the weekdays that change", async () => {
    actions.listPlanVersionsFromAction.mockResolvedValue({
      ok: true,
      data: [
        { weekday: 0, validFrom: "2027-02-01" },
        { weekday: 1, validFrom: "2027-03-01" },
      ],
    });
    const { user } = renderDialog();
    await waitFor(() =>
      expect(actions.listPlanVersionsFromAction).toHaveBeenCalled(),
    );
    expect(screen.queryByText(/Ersetzt den bereits geplanten/)).toBeNull();

    await user.click(addButton(0));

    expect(
      await screen.findByText(
        /Ersetzt den bereits geplanten Stundenplan ab 01\.02\.2027\./,
      ),
    ).toBeInTheDocument();
    expect(actions.listPlanVersionsFromAction).toHaveBeenCalledWith(
      "child-1",
      "2026-12-01",
    );
  });

  it("starts empty without any plan, and unfolds the weekend on request", async () => {
    const { user } = renderDialog([]);

    expect(screen.queryByText(/Aktueller Plan gilt seit/)).toBeNull();
    expect(screen.getAllByText("Kein Unterricht.")).toHaveLength(5);
    await user.click(
      screen.getByRole("button", { name: "Samstag und Sonntag anzeigen" }),
    );
    expect(screen.getAllByText("Kein Unterricht.")).toHaveLength(7);
  });

  it("keeps the window open with the server's refusal", async () => {
    actions.saveWeeklyPlanAction.mockResolvedValue({
      ok: false,
      error: "Blöcke überschneiden sich (08:00–12:00 und 11:00–13:00).",
    });
    const { user, onSaved, onOpenChange } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(
      await screen.findByText(
        "Blöcke überschneiden sich (08:00–12:00 und 11:00–13:00).",
      ),
    ).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("asks for a date when 'Gültig ab' is emptied", async () => {
    const { user } = renderDialog();

    fireEvent.change(screen.getByLabelText("Gültig ab"), {
      target: { value: "" },
    });
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(screen.getByText("Bitte „Gültig ab“ wählen.")).toBeInTheDocument();
    expect(actions.saveWeeklyPlanAction).not.toHaveBeenCalled();
  });

  it("closes without saving on Abbrechen", async () => {
    const { user, onOpenChange } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(actions.saveWeeklyPlanAction).not.toHaveBeenCalled();
  });
});
