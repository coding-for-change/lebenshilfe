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
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedSchedule,
  SerializedVertretung,
} from "../../serialize";
import type { Unplaced } from "../../child-day";
import type { Span } from "@/lib/calendar-fill";

// The "+" menu and the chips in a day of the admin week calendar: Zuweisung,
// Vertretung and sick day of one child on one day. The calendar passes the
// day's date (week-calendar.test.tsx checks which one, also around a change
// of summer time); this section saves exactly that, shows a refusal where the
// admin is looking, and saves nothing when the admin goes back or closes the
// menu. A Zuweisung is saved as the Schulbegleiter's complete windows of the
// date, for that date only or from it on.

type Ok = ActionResult<{ success: true }>;
const ok: Ok = { ok: true, data: { success: true } };

const actions = vi.hoisted(() => ({
  changeAssignmentAction:
    vi.fn<
      (input: {
        childId: string;
        profileId: string;
        date: string;
        scope: "day" | "from";
        blocks: { startTime: string; endTime: string }[];
      }) => Promise<Ok>
    >(),
  resetAssignmentDayAction:
    vi.fn<(childId: string, profileId: string, date: string) => Promise<Ok>>(),
  listAssignmentVersionsFromAction:
    vi.fn<
      (
        childId: string,
        profileId: string,
        date: string,
      ) => Promise<ActionResult<string[]>>
    >(),
  listPlanVersionsFromAction:
    vi.fn<
      (
        childId: string,
        validFrom: string,
      ) => Promise<ActionResult<{ weekday: number; validFrom: string }[]>>
    >(),
  createVertretungAction:
    vi.fn<
      (input: {
        childId: string;
        substituteProfileId: string;
        replacedProfileId?: string | null;
        date: string;
      }) => Promise<Ok>
    >(),
  updateVertretungAction:
    vi.fn<
      (
        childId: string,
        date: string,
        input: { substituteProfileId: string },
        replacedProfileId?: string | null,
      ) => Promise<Ok>
    >(),
  deleteVertretungAction:
    vi.fn<
      (
        childId: string,
        date: string,
        replacedProfileId?: string | null,
      ) => Promise<Ok>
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
  listBusyTimesAction: vi.fn(),
  listSickSchoolAssistantsAction: vi.fn(),
  createSickDayAsAdminAction: vi.fn(),
  listSickDaysForSchoolAssistantAction: vi.fn(),
  updateAbsenceNoteAction:
    vi.fn<
      (
        id: string,
        input: { version: string; note: string | null },
      ) => Promise<Ok>
    >(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { DayQuickAddSection } from "./day-quick-add";
import { AssignmentForm } from "./assignment-form";
import type { Placing } from "./placing";
import { PAST_START_HINT } from "./past-start-hint";
import type { SchoolAssistantOption } from "./school-assistant-combobox";

const CHILD_ID = "child-1";
// Thursday 22 Oct 2026; "today" is the day before unless a test says so.
const DATE = "2026-10-22";
const WEEKDAY = 3;
const TODAY = "2026-10-21T08:00:00Z";
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
type Kind = "Zuweisung" | "Vertretung" | "Schulbegleiter krank" | "Kind krank";
const SCHOOL_ASSISTANTS: SchoolAssistantOption[] = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
  { id: "profile-3", name: "Testperson Drei" },
];
/** A Schulbegleiter whose invitation is open: a profile, no account yet. */
const INVITED: SchoolAssistantOption = {
  id: "profile-3",
  name: "Testperson Drei",
  invitationOpen: true,
};

function renderDay(
  data: {
    assignments?: SerializedAssignment[];
    /** The weekly windows; left out, the day follows them. */
    weeklyAssignments?: SerializedAssignment[];
    /** Left out: the day has a Stundenplan when it has blocks. */
    hasPlan?: boolean;
    absence?: SerializedAbsence | null;
    vertretungen?: SerializedVertretung[];
    daySchedules?: SerializedSchedule[];
    sickUserIds?: Set<string>;
    schoolAssistantOptions?: SchoolAssistantOption[];
    /**
     * What has no place in a block, as the calendar works it out; left out,
     * every Zuweisung and Vertretung of the day (each then has its chip).
     */
    unplaced?: Unplaced;
    /** Left out: the day's blocks, both for the day and the weekly plan. */
    lessons?: { day: Span[] | null; weekly: Span[] | null };
    /** Tap-to-place in progress. */
    placing?: Placing;
  } = {},
) {
  const onChanged = vi.fn();
  const onPlace = vi.fn();
  const onOpenWeeklyPlan = vi.fn();
  const user = userEvent.setup();
  const hasPlan = data.hasPlan ?? (data.daySchedules ?? []).length > 0;
  const lessons = hasPlan
    ? (data.daySchedules ?? []).map((b) => ({
        start: b.startTime,
        end: b.endTime,
      }))
    : null;
  const unplacedOf = (vertretungen: SerializedVertretung[]): Unplaced =>
    data.unplaced ?? {
      assignments: (data.assignments ?? []).map((a) => ({
        ...a,
        reason: "außerhalb des Stundenplans",
      })),
      vertretungen: vertretungen.map((v) => ({
        ...v,
        reason: "kein Stundenplan",
        empty: false,
      })),
    };
  const day = (
    absence: SerializedAbsence | null,
    vertretungen: SerializedVertretung[] = data.vertretungen ?? [],
  ) => (
    <DayQuickAddSection
      isoDate={DATE}
      childId={CHILD_ID}
      childName="Testkind Eins"
      lessons={data.lessons ?? { day: lessons, weekly: lessons }}
      unplaced={unplacedOf(vertretungen)}
      entries={[]}
      assignments={data.assignments ?? []}
      weeklyAssignments={data.weeklyAssignments ?? data.assignments ?? []}
      hasPlan={hasPlan}
      absence={absence}
      vertretungen={vertretungen}
      daySchedules={data.daySchedules ?? []}
      sickUserIds={data.sickUserIds}
      schoolAssistantOptions={data.schoolAssistantOptions ?? SCHOOL_ASSISTANTS}
      onPlace={onPlace}
      placing={data.placing}
      onOpenWeeklyPlan={onOpenWeeklyPlan}
      onChanged={onChanged}
    />
  );
  const { rerender } = render(day(data.absence ?? null));
  /** The calendar after it loaded the day again, with this sick day. */
  const reload = (absence: SerializedAbsence | null) => rerender(day(absence));
  /** The calendar after it loaded the day again, with these Vertretungen. */
  const reloadVertretungen = (vertretungen: SerializedVertretung[]) =>
    rerender(day(data.absence ?? null, vertretungen));
  return {
    user,
    onChanged,
    onPlace,
    onOpenWeeklyPlan,
    reload,
    reloadVertretungen,
  };
}

/**
 * The Zuweisung form as a tap on a section or "Zeit eingeben" opens it
 * (the "+" itself only asks who, then waits for a tap; see below).
 */
function renderAssignmentForm(
  data: Parameters<typeof renderDay>[0] & object = {},
) {
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const hasPlan = data.hasPlan ?? (data.daySchedules ?? []).length > 0;
  const lessons = hasPlan
    ? (data.daySchedules ?? []).map((b) => ({
        start: b.startTime,
        end: b.endTime,
      }))
    : null;
  render(
    <AssignmentForm
      childId={CHILD_ID}
      childName="Testkind Eins"
      lessons={data.lessons ?? { day: lessons, weekly: lessons }}
      isoDate={DATE}
      dayAssignments={data.assignments ?? []}
      weeklyAssignments={data.weeklyAssignments ?? data.assignments ?? []}
      schoolAssistantOptions={data.schoolAssistantOptions ?? SCHOOL_ASSISTANTS}
      childSick={(data.absence ?? null) !== null}
      onSaved={onChanged}
      onCancel={() => {}}
    />,
  );
  return { user, onChanged };
}

/** Opens the "+" menu and picks a kind of entry. */
async function choose(user: ReturnType<typeof userEvent.setup>, kind: Kind) {
  await user.click(screen.getByRole("button", { name: ADD }));
  await user.click(await screen.findByRole("button", { name: kind }));
}

/** Picks a Schulbegleiter in the open form's combobox. */
async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name }));
}

/**
 * A Vertretung of the day by Testperson Zwei for `replaced`; without times
 * for all of their time.
 */
function vertretungBlock(
  startTime: string | null = null,
  endTime: string | null = null,
  replaced = { id: "profile-1", name: "Testperson Eins" },
): SerializedVertretung {
  return {
    id: `vertretung-${replaced.id}-${startTime ?? "whole"}`,
    substituteProfileId: "profile-2",
    substituteUserId: null,
    substituteUserName: "Testperson Zwei",
    replacedProfileId: replaced.id,
    replacedUserName: replaced.name,
    date: DATE,
    startTime,
    endTime,
  };
}

/** The chip of a Zuweisung window without a place in a block. */
const assignmentChip = (name: string, times: string) =>
  screen.getByRole("button", {
    name: new RegExp(`^Zuweisung ${name}, ${times}`),
  });

/** The chip of a Vertretung without a place in a block. */
const vertretungChip = (replaced: string, times = "") =>
  screen.getByRole("button", {
    name: new RegExp(
      `^Vertretung: Testperson Zwei vertritt ${replaced}${times ? ` – ${times}` : ""}`,
    ),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(TODAY) });
  for (const action of Object.values(actions)) {
    (action as (typeof actions)["deleteAbsenceAction"]).mockResolvedValue(ok);
  }
  actions.listAssignmentVersionsFromAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  actions.listPlanVersionsFromAction.mockResolvedValue({ ok: true, data: [] });
  actions.listBusyTimesAction.mockResolvedValue({ ok: true, data: [] });
  actions.listSickSchoolAssistantsAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  actions.listSickDaysForSchoolAssistantAction.mockResolvedValue({
    ok: true,
    data: { sickDays: [], handedOverMonths: [] },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A Zuweisung window of the day. */
function slot(
  id: string,
  profileId: string,
  userName: string,
  startTime: string | null,
  endTime: string | null,
  source: "day" | "plan" = "plan",
): SerializedAssignment {
  return {
    id,
    profileId,
    userId: null,
    userName,
    weekday: WEEKDAY,
    startTime,
    endTime,
    source,
  };
}

/** The open Zuweisung form (its title is its first line). */
async function assignmentForm(title: string) {
  return within((await screen.findByText(title)).parentElement!);
}

describe("DayQuickAddSection", () => {
  describe("Zuweisung", () => {
    it("assigns the picked Schulbegleiter on this date only, for the whole Stundenplan", async () => {
      const { user, onChanged } = renderAssignmentForm();

      const form = await assignmentForm("Neue Zuweisung");
      expect(form.getByRole("checkbox", { name: /Ganzer Tag/ })).toBeChecked();
      expect(form.getByRole("radio", { name: /Nur dieser Tag/ })).toBeChecked();
      await pick(user, "Testperson Zwei");
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledTimes(1);
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-2",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: null, endTime: null }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
        description: "Nur am 22.10.2026 – andere Tage bleiben unverändert.",
      });
    });

    // Decided on main 2026-12-22: the Schulbegleiter field starts empty, so
    // nobody is assigned just for being first in the list.
    it("starts with no Schulbegleiter picked, refuses to save until one is chosen, then saves the choice", async () => {
      const { user, onChanged } = renderAssignmentForm();

      const form = await assignmentForm("Neue Zuweisung");
      const field = form.getByRole("combobox");
      expect(field).not.toHaveTextContent("Testperson");
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(
        form.getByText("Bitte Schulbegleiter wählen."),
      ).toBeInTheDocument();
      expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Eins");
      expect(field).toHaveTextContent("Testperson Eins");
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: null, endTime: null }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    // Decided on main 2026-12-22: only the Historie's new entry offers a
    // Schulbegleiter whose invitation is open disabled; a Zuweisung can be
    // planned for them.
    it("lets the admin pick a Schulbegleiter whose invitation is open, and assigns them", async () => {
      const { user, onChanged } = renderAssignmentForm({
        schoolAssistantOptions: [...SCHOOL_ASSISTANTS.slice(0, 2), INVITED],
      });

      await user.click(screen.getByRole("combobox"));
      const invited = await screen.findByRole("option", {
        name: "Testperson Drei",
      });
      expect(invited).not.toHaveAttribute("aria-disabled", "true");
      await user.click(invited);
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({ profileId: "profile-3" }),
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    it("assigns with times from the date on, warning about the later Zuweisung it replaces", async () => {
      actions.listAssignmentVersionsFromAction.mockResolvedValue({
        ok: true,
        data: [DATE, "2026-11-05"],
      });
      const { user } = renderAssignmentForm();

      const form = await assignmentForm("Neue Zuweisung");
      await pick(user, "Testperson Zwei");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "09:00" },
      });
      fireEvent.change(form.getByLabelText("Bis"), {
        target: { value: "11:30" },
      });
      await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));

      expect(form.getByText("Jeden Donnerstag ab 22.10.2026")).toBeVisible();
      expect(
        await form.findByText(
          "Ersetzt die bereits geplante Zuweisung ab 05.11.2026.",
        ),
      ).toBeInTheDocument();
      expect(actions.listAssignmentVersionsFromAction).toHaveBeenCalledWith(
        CHILD_ID,
        "profile-2",
        DATE,
      );
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-2",
        date: DATE,
        scope: "from",
        blocks: [{ startTime: "09:00", endTime: "11:30" }],
      });
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
          description: "Jeden Donnerstag ab 22.10.2026.",
        }),
      );
    });

    it("adds the window to the Schulbegleiter's other windows of the date, and leaves the others' alone", async () => {
      const { user } = renderAssignmentForm({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00"),
        ],
      });

      await pick(user, "Testperson Eins");
      const form = await assignmentForm("Neue Zuweisung");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "11:00" },
      });
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "profile-1",
          blocks: [
            { startTime: "08:00", endTime: "10:00" },
            { startTime: "11:00", endTime: "12:00" },
          ],
        }),
      );
    });

    describe("beyond the Stundenplan", () => {
      // The day's Stundenplan is 08–12; the admin enters 07–09.
      const daySchedules = [
        { id: "s1", weekday: WEEKDAY, startTime: "08:00", endTime: "12:00" },
      ];
      const QUESTION =
        "Der Stundenplan von Testkind Eins an diesem Tag: 08:00–12:00. Die Zuweisung reicht darüber hinaus (07:00–08:00 Uhr).";

      async function enter(
        user: ReturnType<typeof userEvent.setup>,
        from: string,
        to: string,
      ) {
        await pick(user, "Testperson Eins");
        const form = await assignmentForm("Neue Zuweisung");
        await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
        fireEvent.change(form.getByLabelText("Von"), {
          target: { value: from },
        });
        fireEvent.change(form.getByLabelText("Bis"), {
          target: { value: to },
        });
        return form;
      }

      it("asks before saving, and saves nothing until answered", async () => {
        const { user, onChanged } = renderAssignmentForm({ daySchedules });
        const form = await enter(user, "07:00", "09:00");

        expect(form.getByText(QUESTION)).toBeInTheDocument();
        await user.click(form.getByRole("button", { name: "Anlegen" }));

        expect(
          form.getByText("Bitte wählen, ob der Stundenplan mit geändert wird."),
        ).toBeInTheDocument();
        expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("saves the Stundenplan with it once the admin says yes, and says so", async () => {
        actions.changeAssignmentAction.mockResolvedValueOnce({
          ok: true,
          data: { success: true, scheduleExtended: true },
        } as Ok);
        const { user, onChanged } = renderAssignmentForm({ daySchedules });
        const form = await enter(user, "07:00", "09:00");

        await user.click(
          form.getByRole("radio", {
            name: "Ja, Stundenplan für diesen Tag auch auf 07:00–12:00 ändern",
          }),
        );
        await user.click(form.getByRole("button", { name: "Anlegen" }));

        expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
          childId: CHILD_ID,
          profileId: "profile-1",
          date: DATE,
          scope: "day",
          blocks: [{ startTime: "07:00", endTime: "09:00" }],
          extendSchedule: true,
        });
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
          description:
            "Nur am 22.10.2026 – andere Tage bleiben unverändert. Der Stundenplan wurde mit geändert.",
        });
      });

      it("keeps the Zuweisung within the Stundenplan when the admin says no, and says what is saved", async () => {
        const { user } = renderAssignmentForm({ daySchedules });
        const form = await enter(user, "07:00", "09:00");

        await user.click(
          form.getByRole("radio", {
            name: "Nein, nur innerhalb des Stundenplans zuweisen: 08:00–09:00",
          }),
        );
        await user.click(form.getByRole("button", { name: "Anlegen" }));

        expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
          expect.objectContaining({
            blocks: [{ startTime: "08:00", endTime: "09:00" }],
            extendSchedule: undefined,
          }),
        );
      });

      it("saves nothing when no time stays within the Stundenplan", async () => {
        const { user } = renderAssignmentForm({ daySchedules });
        const form = await enter(user, "13:00", "14:00");

        await user.click(
          form.getByRole("radio", {
            name: "Nein – dann bleibt keine Zeit zum Zuweisen",
          }),
        );
        await user.click(form.getByRole("button", { name: "Anlegen" }));

        expect(
          form.getByText(
            "Innerhalb des Stundenplans bleibt keine Zeit. Bitte die Zeit ändern.",
          ),
        ).toBeInTheDocument();
        expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      });

      it("asks about the weekly Stundenplan from the date on, names the later Stundenplan it replaces, and forgets the answer when the times change", async () => {
        actions.listPlanVersionsFromAction.mockResolvedValue({
          ok: true,
          data: [
            { weekday: WEEKDAY, validFrom: DATE },
            { weekday: WEEKDAY, validFrom: "2026-11-05" },
            { weekday: 0, validFrom: "2026-11-02" },
          ],
        });
        const { user } = renderAssignmentForm({ daySchedules });
        const form = await enter(user, "07:00", "09:00");
        await user.click(
          form.getByRole("radio", { name: /^Ja, Stundenplan für diesen Tag/ }),
        );

        await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
        expect(
          form.getByText(
            "Der Stundenplan von Testkind Eins donnerstags ab 22.10.2026: 08:00–12:00. Die Zuweisung reicht darüber hinaus (07:00–08:00 Uhr).",
          ),
        ).toBeInTheDocument();
        const yes = form.getByRole("radio", {
          name: "Ja, Stundenplan ab diesem Datum auch auf 07:00–12:00 ändern",
        });
        expect(yes).not.toBeChecked();

        await user.click(yes);
        expect(
          await form.findByText(
            "Ersetzt auch die geplante Stundenplan-Änderung ab 05.11.2026.",
          ),
        ).toBeInTheDocument();
        expect(actions.listPlanVersionsFromAction).toHaveBeenCalledWith(
          CHILD_ID,
          DATE,
        );
        fireEvent.change(form.getByLabelText("Von"), {
          target: { value: "06:30" },
        });
        expect(
          form.getByRole("radio", {
            name: "Ja, Stundenplan ab diesem Datum auch auf 06:30–12:00 ändern",
          }),
        ).not.toBeChecked();
      });

      // On the child's sick day the server refuses a Stundenplan of that
      // day (review of the calendar feedback): the question says so up
      // front instead of offering a "ja" that only fails on save.
      it("says up front on the child's sick day that the day's Stundenplan can't change, and still offers it from the date on", async () => {
        const { user } = renderAssignmentForm({
          daySchedules,
          absence: {
            id: "absence-1",
            version: "2026-10-22T06:30:00.000Z",
            date: DATE,
            note: null,
          },
        });
        const form = await enter(user, "07:00", "09:00");

        expect(form.getByText(QUESTION)).toBeInTheDocument();
        expect(
          form.getByText(
            "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
          ),
        ).toBeInTheDocument();
        expect(
          form.queryByRole("radio", { name: /^Ja, Stundenplan/ }),
        ).toBeNull();
        await user.click(form.getByRole("button", { name: "Anlegen" }));
        expect(actions.changeAssignmentAction).not.toHaveBeenCalled();

        await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
        expect(
          form.getByRole("radio", {
            name: "Ja, Stundenplan ab diesem Datum auch auf 07:00–12:00 ändern",
          }),
        ).toBeInTheDocument();
        expect(
          form.queryByText(/Kind krank – an diesem Tag/),
        ).not.toBeInTheDocument();
      });

      // "Ab diesem Datum" with "ja" extends a Stundenplan of the date's own
      // too (facade, tests/db/children-planning.test.ts); the form says so.
      it("says that “ja” from the date on also changes the date's own Stundenplan", async () => {
        const { user } = renderAssignmentForm({
          daySchedules,
          lessons: {
            day: [{ start: "09:00", end: "12:00" }],
            weekly: [{ start: "08:00", end: "12:00" }],
          },
        });
        const form = await enter(user, "07:00", "09:00");
        await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
        await user.click(
          form.getByRole("radio", {
            name: "Ja, Stundenplan ab diesem Datum auch auf 07:00–12:00 ändern",
          }),
        );

        expect(
          form.getByText(
            "An diesem Tag gilt ein eigener Stundenplan; er wird auch auf 07:00–12:00 geändert.",
          ),
        ).toBeInTheDocument();
      });

      it("asks nothing when the times fit the Stundenplan", async () => {
        const { user } = renderAssignmentForm({ daySchedules });
        const form = await enter(user, "09:00", "10:00");

        expect(form.queryByText(/reicht darüber hinaus/)).toBeNull();
        await user.click(form.getByRole("button", { name: "Anlegen" }));

        await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
          description: "Nur am 22.10.2026 – andere Tage bleiben unverändert.",
        });
      });
    });

    it("lists only the windows without a place in a block, with the reason", () => {
      const outside = slot(
        "a1",
        "profile-1",
        "Testperson Eins",
        "14:00",
        "15:00",
      );
      renderDay({
        assignments: [
          outside,
          slot("a2", "profile-2", "Testperson Zwei", "08:00", "10:00"),
        ],
        daySchedules: [
          { id: "s1", weekday: WEEKDAY, startTime: "08:00", endTime: "12:00" },
        ],
        unplaced: {
          assignments: [{ ...outside, reason: "außerhalb des Stundenplans" }],
          vertretungen: [],
        },
      });

      expect(assignmentChip("Testperson Eins", "14:00–15:00")).toHaveAttribute(
        "title",
        "Zuweisung Testperson Eins, 14:00–15:00 – außerhalb des Stundenplans",
      );
      expect(
        screen.queryByRole("button", { name: /Testperson Zwei/ }),
      ).toBeNull();
    });

    it("offers “Ab diesem Datum” for a past day too, and says what that changes", async () => {
      vi.setSystemTime(new Date("2026-10-23T08:00:00Z"));
      const { user } = renderAssignmentForm();

      const form = await assignmentForm("Neue Zuweisung");

      expect(form.queryByText(PAST_START_HINT)).not.toBeInTheDocument();
      await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
      expect(form.getByText(PAST_START_HINT)).toBeInTheDocument();
    });

    it("asks for a Schulbegleiter when there is none to pick, and saves nothing", async () => {
      const { user, onChanged } = renderAssignmentForm({
        schoolAssistantOptions: [],
      });

      expect(screen.getByRole("combobox")).toHaveTextContent(
        "Keine Schulbegleiter.",
      );
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte Schulbegleiter wählen."),
      ).toBeInTheDocument();
      expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderAssignmentForm();
      actions.changeAssignmentAction.mockResolvedValueOnce({
        ok: false,
        error: "Kind nicht gefunden.",
      });

      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText("Kind nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Neue Zuweisung")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("shows each chip with its times unless it is the whole day, and names why it has no place in a block", () => {
      renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", null, null),
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00", "day"),
        ],
      });

      expect(screen.getByText("Testperson Eins")).toBeInTheDocument();
      expect(assignmentChip("Testperson Eins", "Ganzer Tag")).toHaveAttribute(
        "title",
        "Zuweisung Testperson Eins, Ganzer Tag – außerhalb des Stundenplans",
      );
      expect(
        screen.getByText("Testperson Zwei 10:00–12:00"),
      ).toBeInTheDocument();
      expect(assignmentChip("Testperson Zwei", "10:00–12:00")).toHaveAttribute(
        "title",
        "Zuweisung Testperson Zwei, 10:00–12:00 – außerhalb des Stundenplans – nur an diesem Tag",
      );
    });

    it("changes a window from its chip, keeping the Schulbegleiter's other windows", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("a2", "profile-1", "Testperson Eins", "11:00", "12:00"),
        ],
      });

      await user.click(assignmentChip("Testperson Eins", "08:00–10:00"));
      const form = await assignmentForm(
        "Zuweisung bearbeiten · Testperson Eins",
      );
      expect(form.queryByRole("combobox")).toBeNull();
      expect(form.getByLabelText("Von")).toHaveValue("08:00");
      fireEvent.change(form.getByLabelText("Bis"), {
        target: { value: "09:00" },
      });
      await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
      await user.click(form.getByRole("button", { name: "Speichern" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: DATE,
        scope: "from",
        blocks: [
          { startTime: "11:00", endTime: "12:00" },
          { startTime: "08:00", endTime: "09:00" },
        ],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    it("removes a window from its chip, for the chosen days", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("a2", "profile-1", "Testperson Eins", "11:00", "12:00"),
        ],
      });

      await user.click(assignmentChip("Testperson Eins", "11:00–12:00"));
      const form = await assignmentForm(
        "Zuweisung bearbeiten · Testperson Eins",
      );
      await user.click(form.getByRole("button", { name: "Entfernen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: "08:00", endTime: "10:00" }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Zuweisung entfernt.", {
        description: "Nur am 22.10.2026 – andere Tage bleiben unverändert.",
      });
    });

    it("keeps the chip's form open with the server's refusal", async () => {
      actions.changeAssignmentAction.mockResolvedValueOnce({
        ok: false,
        error: "Blöcke überschneiden sich.",
      });
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
        ],
      });

      await user.click(assignmentChip("Testperson Eins", "08:00–10:00"));
      const form = await assignmentForm(
        "Zuweisung bearbeiten · Testperson Eins",
      );
      await user.click(form.getByRole("button", { name: "Speichern" }));

      expect(
        await form.findByText("Blöcke überschneiden sich."),
      ).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("resets a date's own Zuweisung to the weekly one, offered only there", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00", "day"),
        ],
        weeklyAssignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("b0", "profile-2", "Testperson Zwei", "08:00", "12:00"),
        ],
      });

      await user.click(assignmentChip("Testperson Eins", "08:00–10:00"));
      expect(
        (
          await assignmentForm("Zuweisung bearbeiten · Testperson Eins")
        ).queryByRole("button", { name: "Wieder den Wochenplan verwenden" }),
      ).toBeNull();
      await user.keyboard("{Escape}");

      await user.click(assignmentChip("Testperson Zwei", "10:00–12:00"));
      const form = await assignmentForm(
        "Zuweisung bearbeiten · Testperson Zwei",
      );
      // A full reset, unlike a ghost's "Wieder hinzufügen": it says so.
      const reset = form.getByRole("button", {
        name: "Wieder den Wochenplan verwenden",
      });
      expect(reset).toHaveAccessibleDescription(
        "Setzt den ganzen Tag zurück: Alle Änderungen dieses Tages gehen verloren, es gilt wieder die wöchentliche Zuweisung (08:00–12:00).",
      );
      await user.click(reset);

      expect(actions.resetAssignmentDayAction).toHaveBeenCalledWith(
        CHILD_ID,
        "profile-2",
        DATE,
        undefined,
      );
      expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith(
        "Wöchentliche Zuweisung gilt wieder.",
        { description: "Für 22.10.2026." },
      );
    });

    it("says when the full reset leaves no Zuweisung that weekday", async () => {
      const { user } = renderDay({
        assignments: [
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00", "day"),
        ],
        weeklyAssignments: [],
      });

      await user.click(assignmentChip("Testperson Zwei", "10:00–12:00"));
      const form = await assignmentForm(
        "Zuweisung bearbeiten · Testperson Zwei",
      );
      expect(
        form.getByRole("button", { name: "Wieder den Wochenplan verwenden" }),
      ).toHaveAccessibleDescription(
        "Setzt den ganzen Tag zurück: Alle Änderungen dieses Tages gehen verloren, es gilt wieder der Wochenplan – an diesem Wochentag ohne Zuweisung.",
      );
    });
  });

  describe("Vertretung", () => {
    /** Eins and Drei are assigned that day, Eins all day, Drei 10–12. */
    const assigned = [
      slot("a1", "profile-1", "Testperson Eins", null, null),
      slot("a3", "profile-3", "Testperson Drei", "10:00", "12:00"),
    ];
    const schedule = (startTime: string, endTime: string) => ({
      id: `schedule-${startTime}`,
      weekday: WEEKDAY,
      startTime,
      endTime,
    });

    it("shows a Vertretung without a place in a block as a chip, with whom it replaces", () => {
      renderDay({
        assignments: assigned,
        vertretungen: [vertretungBlock()],
      });

      expect(vertretungChip("Testperson Eins")).toHaveAttribute(
        "title",
        "Vertretung: Testperson Zwei vertritt Testperson Eins – kein Stundenplan",
      );
      expect(
        within(vertretungChip("Testperson Eins")).getByText("Testperson Zwei"),
      ).not.toHaveClass("line-through");
    });

    it("shows a sick Schulbegleiter's chip in warm grey, still to be changed", async () => {
      const sick = { ...assigned[0], userId: "user-sick" };
      const { user } = renderDay({
        assignments: [sick, ...assigned.slice(1)],
        sickUserIds: new Set(["user-sick"]),
      });

      const chip = assignmentChip("Testperson Eins", "Ganzer Tag");
      expect(chip).toHaveAttribute(
        "title",
        "Zuweisung Testperson Eins, Ganzer Tag – außerhalb des Stundenplans – Schulbegleiter krank",
      );
      expect(chip).toHaveClass("bg-stone-400/30");
      expect(assignmentChip("Testperson Drei", "10:00–12:00")).not.toHaveClass(
        "bg-stone-400/30",
      );

      await user.click(chip);
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("shows a sick substitute's chip in warm grey as well", () => {
      renderDay({
        assignments: assigned,
        vertretungen: [{ ...vertretungBlock(), substituteUserId: "user-sick" }],
        sickUserIds: new Set(["user-sick"]),
      });

      expect(
        screen.getByTitle(/Testperson Zwei ist krank gemeldet/),
      ).toHaveClass("bg-stone-400/30");
    });

    it("greys out a Vertretung with nothing left to cover, and says so", async () => {
      const empty = vertretungBlock(null, null, {
        id: "profile-3",
        name: "Testperson Drei",
      });
      const { user } = renderDay({
        assignments: assigned,
        daySchedules: [schedule("13:00", "15:00")],
        vertretungen: [empty],
        unplaced: {
          assignments: [],
          vertretungen: [
            {
              ...empty,
              reason: "an diesem Tag gibt es nichts zu vertreten",
              empty: true,
            },
          ],
        },
      });

      const chip = screen.getByTitle(
        "Vertretung: Testperson Zwei vertritt Testperson Drei – an diesem Tag gibt es nichts zu vertreten",
      );
      expect(chip).toHaveClass("text-muted-foreground");
      expect(within(chip).getByText("Testperson Zwei")).toHaveClass(
        "line-through",
      );
      await user.click(chip);
      expect(
        await screen.findByText(
          "An diesem Tag gibt es nichts mehr zu vertreten.",
        ),
      ).toBeInTheDocument();
    });

    it("changes the substitute and the time of one Vertretung, showing whom it replaces", async () => {
      const { user, onChanged } = renderDay({
        assignments: assigned,
        vertretungen: [
          vertretungBlock("08:00", "10:00"),
          vertretungBlock("11:00", "13:00"),
        ],
      });

      await user.click(vertretungChip("Testperson Eins", "11:00–13:00"));
      expect(
        await screen.findByText("Vertretung bearbeiten"),
      ).toBeInTheDocument();
      expect(screen.getByText("Wer fällt aus?")).toBeInTheDocument();
      expect(
        screen.getByText("Wer fällt aus?").nextElementSibling,
      ).toHaveTextContent("Testperson Eins · 11:00–13:00");
      expect(screen.getByLabelText("Von")).toHaveValue("11:00");
      await pick(user, "Testperson Drei");
      fireEvent.change(screen.getByLabelText("Bis"), {
        target: { value: "12:00" },
      });
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledExactlyOnceWith(
        "vertretung-profile-1-11:00",
        {
          substituteProfileId: "profile-3",
          startTime: "11:00",
          endTime: "12:00",
        },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    // Clicking the chosen person in the field deselects them, so the field of
    // an existing Vertretung can be emptied.
    it("asks for the substitute when the admin empties the field, sends nothing, then saves the new choice", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock()],
      });

      await user.click(vertretungChip("Testperson Eins"));
      await screen.findByText("Vertretung bearbeiten");
      const field = screen.getByRole("combobox");
      expect(field).toHaveTextContent("Testperson Zwei");
      await pick(user, "Testperson Zwei");
      expect(field).toHaveTextContent("Wer springt ein?");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(
        screen.getByText("Bitte den Vertreter wählen."),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertretung bearbeiten")).toBeInTheDocument();
      expect(actions.updateVertretungAction).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Drei");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.updateVertretungAction).toHaveBeenCalledWith(
        "vertretung-profile-1-whole",
        { substituteProfileId: "profile-3", startTime: null, endTime: null },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    // Each opening of the popover starts from the saved substitute (#538).
    it("drops a substitute picked but not saved when the popover opens again", async () => {
      const { user } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });

      await user.click(vertretungChip("Testperson Eins", "08:00–12:00"));
      await screen.findByText("Vertretung bearbeiten");
      await pick(user, "Testperson Drei");
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Drei");
      await user.keyboard("{Escape}");
      expect(screen.queryByText("Vertretung bearbeiten")).toBeNull();

      await user.click(vertretungChip("Testperson Eins", "08:00–12:00"));
      await screen.findByText("Vertretung bearbeiten");

      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Zwei");
      expect(actions.updateVertretungAction).not.toHaveBeenCalled();
    });

    it("opens again without the error of the last opening", async () => {
      const { user } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });

      await user.click(vertretungChip("Testperson Eins", "08:00–12:00"));
      await screen.findByText("Vertretung bearbeiten");
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Speichern" }));
      expect(screen.getByText("Bitte den Vertreter wählen.")).toBeVisible();
      await user.keyboard("{Escape}");

      await user.click(vertretungChip("Testperson Eins", "08:00–12:00"));
      await screen.findByText("Vertretung bearbeiten");

      expect(screen.queryByText("Bitte den Vertreter wählen.")).toBeNull();
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Zwei");
    });

    it("shows the substitute the calendar loaded since, also while the popover is open", async () => {
      const { user, reloadVertretungen } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });
      const byDrei = {
        ...vertretungBlock("08:00", "12:00"),
        substituteProfileId: "profile-3",
        substituteUserName: "Testperson Drei",
      };

      reloadVertretungen([byDrei]);
      await user.click(
        screen.getByRole("button", {
          name: /^Vertretung: Testperson Drei vertritt Testperson Eins/,
        }),
      );
      await screen.findByText("Vertretung bearbeiten");
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Drei");

      reloadVertretungen([vertretungBlock("08:00", "12:00")]);
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Zwei");
    });

    it("keeps the Vertretung's popover open with the server's refusal", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock()],
      });
      actions.updateVertretungAction.mockResolvedValueOnce({
        ok: false,
        error: "Vertretung nicht gefunden.",
      });

      await user.click(vertretungChip("Testperson Eins"));
      await user.click(
        await screen.findByRole("button", { name: "Speichern" }),
      );

      expect(
        await screen.findByText("Vertretung nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertretung bearbeiten")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("deletes a Vertretung from its popover once the admin confirms", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock()],
      });

      await user.click(vertretungChip("Testperson Eins"));
      await user.click(
        await screen.findByRole("button", { name: "Vertretung löschen" }),
      );

      const question = await screen.findByRole("dialog", {
        name: "Vertretung löschen?",
      });
      expect(question).toHaveTextContent(
        "Testperson Zwei vertritt dann nicht mehr für Testperson Eins.",
      );
      expect(actions.deleteVertretungAction).not.toHaveBeenCalled();
      await user.click(
        within(question).getByRole("button", { name: "Vertretung löschen" }),
      );
      expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
        "vertretung-profile-1-whole",
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung entfernt.");
      expect(actions.updateVertretungAction).not.toHaveBeenCalled();
    });
  });

  // A "Löschen" for the Vertretung right above the entries' own (review of
  // the calendar feedback): it is named for what it deletes, and asks.
  it("deletes no Vertretung when the question is cancelled", async () => {
    const { user, onChanged } = renderDay({
      vertretungen: [vertretungBlock()],
    });

    await user.click(vertretungChip("Testperson Eins"));
    await user.click(
      await screen.findByRole("button", { name: "Vertretung löschen" }),
    );

    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Vertretung löschen?" }),
      ).getByRole("button", { name: "Abbrechen" }),
    );

    expect(actions.deleteVertretungAction).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    // The form stays open to change the Vertretung instead.
    expect(screen.getByText("Vertretung bearbeiten")).toBeVisible();
  });

  describe("sick day", () => {
    it("saves the day's date with the trimmed note", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Kind krank");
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

      await choose(user, "Kind krank");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText("Kind nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Kind krank")).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
    });
  });

  // The day's sick day (decided 2026-12-21): its "Krank" label opens
  // "Notiz bearbeiten", which sends the note with the version the calendar
  // showed, so the server can refuse a save after someone else's change
  // (tests/db/child-absence-note.test.ts). Its delete button is a separate
  // control and asks first. Both name the day: the week shows up to seven.
  describe("sick day: note and delete", () => {
    const VERSION = "2026-10-22T06:30:00.000Z";
    const sickDay: SerializedAbsence = {
      id: "absence-1",
      version: VERSION,
      date: DATE,
      note: "Fieber",
    };
    const EDIT = "Kind krank – Notiz bearbeiten (Donnerstag, 22.10.)";
    const DELETE = "Krankheitstag löschen (Donnerstag, 22.10.)";
    const CHANGED_SINCE =
      "Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.";

    async function openNote(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole("button", { name: EDIT }));
      return screen.findByRole("dialog", { name: "Notiz bearbeiten" });
    }

    it("opens the note from the Kind krank label, and names both buttons with the day", async () => {
      const { user } = renderDay({ absence: sickDay });

      const label = screen.getByRole("button", { name: EDIT });
      expect(label).toHaveTextContent("Kind krank");
      expect(screen.getByRole("button", { name: DELETE })).toBeInTheDocument();
      // Two separate controls, not one inside the other.
      expect(label).not.toContainElement(
        screen.getByRole("button", { name: DELETE }),
      );

      const dialog = await openNote(user);
      expect(
        within(dialog).getByText("Krankheitstag am 22.10.2026"),
      ).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("Fieber");
      expect(actions.deleteAbsenceAction).not.toHaveBeenCalled();
    });

    it("saves the changed note, trimmed, with the version it showed", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      const dialog = await openNote(user);
      const note = within(dialog).getByLabelText("Notiz");
      await user.clear(note);
      await user.type(note, "  Arzttermin  ");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(actions.updateAbsenceNoteAction).toHaveBeenCalledWith(
        "absence-1",
        { version: VERSION, note: "Arzttermin" },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Notiz gespeichert.");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("clears the note when the text is removed", async () => {
      const { user } = renderDay({ absence: sickDay });

      const dialog = await openNote(user);
      await user.clear(within(dialog).getByLabelText("Notiz"));
      await user.type(within(dialog).getByLabelText("Notiz"), "   ");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(actions.updateAbsenceNoteAction).toHaveBeenCalledWith(
        "absence-1",
        { version: VERSION, note: null },
      );
    });

    it("keeps the dialog open with the server's refusal and loads the calendar again", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });
      actions.updateAbsenceNoteAction.mockResolvedValueOnce({
        ok: false,
        error: CHANGED_SINCE,
      });

      const dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), ", Husten");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(
        await within(dialog).findByText(CHANGED_SINCE),
      ).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue(
        "Fieber, Husten",
      );
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("never saves the open text over the newer note the calendar loaded, and shows that note when opened again", async () => {
      const { user, reload } = renderDay({ absence: sickDay });
      actions.updateAbsenceNoteAction.mockResolvedValue({
        ok: false,
        error: CHANGED_SINCE,
      });
      const save = (dialog: HTMLElement) =>
        user.click(within(dialog).getByRole("button", { name: "Speichern" }));

      let dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), ", Husten");
      await save(dialog);
      await within(dialog).findByText(CHANGED_SINCE);
      // The calendar has loaded the newer note.
      const newer = {
        ...sickDay,
        version: "2026-10-22T07:00:00.000Z",
        note: "Arzttermin",
      };
      reload(newer);
      await save(dialog);

      // Both saves send the version the dialog opened with.
      expect(
        actions.updateAbsenceNoteAction.mock.calls.map(([, input]) => input),
      ).toEqual([
        { version: VERSION, note: "Fieber, Husten" },
        { version: VERSION, note: "Fieber, Husten" },
      ]);

      await user.click(
        within(dialog).getByRole("button", { name: "Abbrechen" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      dialog = await openNote(user);
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("Arzttermin");
    });

    it("saves nothing when cancelled, and starts again from the stored note", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      let dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), " und Husten");
      await user.click(
        within(dialog).getByRole("button", { name: "Abbrechen" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      dialog = await openNote(user);
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("Fieber");
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      expect(actions.updateAbsenceNoteAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("opens with an empty note for a sick day without one", async () => {
      const { user } = renderDay({ absence: { ...sickDay, note: null } });

      const dialog = await openNote(user);

      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("");
    });

    it("asks before deleting the sick day, and deletes it by its id once confirmed", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      await user.click(screen.getByRole("button", { name: DELETE }));
      const question = await screen.findByRole("dialog", {
        name: "Krankheitstag löschen?",
      });
      expect(question).toHaveTextContent(
        "Der Krankheitstag am Donnerstag, 22.10. wird mit seiner Notiz gelöscht.",
      );
      expect(actions.deleteAbsenceAction).not.toHaveBeenCalled();

      await user.click(
        within(question).getByRole("button", { name: "Löschen" }),
      );

      expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1");
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag entfernt.");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("deletes nothing when the question is cancelled", async () => {
      const { user, onChanged } = renderDay({
        absence: { ...sickDay, note: null },
      });

      await user.click(screen.getByRole("button", { name: DELETE }));
      const question = await screen.findByRole("dialog", {
        name: "Krankheitstag löschen?",
      });
      expect(question).toHaveTextContent(
        "Der Krankheitstag am Donnerstag, 22.10. wird gelöscht.",
      );
      await user.click(
        within(question).getByRole("button", { name: "Abbrechen" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(actions.deleteAbsenceAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("shows the server's refusal to delete, keeps the question open and reports no change", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });
      actions.deleteAbsenceAction.mockResolvedValueOnce({
        ok: false,
        error: "Schon gelöscht.",
      });

      await user.click(screen.getByRole("button", { name: DELETE }));
      const question = await screen.findByRole("dialog", {
        name: "Krankheitstag löschen?",
      });
      await user.click(
        within(question).getByRole("button", { name: "Löschen" }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Schon gelöscht."),
      );
      expect(question).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("is not offered on a Zuweisung", async () => {
      const assignment: SerializedAssignment = {
        id: "assignment-1",
        profileId: "profile-1",
        userId: null,
        userName: "Testperson Eins",
        weekday: WEEKDAY,
        startTime: null,
        endTime: null,
        source: "plan",
      };
      renderDay({ assignments: [assignment] });

      expect(screen.getByText("Testperson Eins")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Notiz bearbeiten/ }),
      ).toBeNull();
    });
  });

  it("saves nothing when the admin goes back or closes the menu, and opens it again at the choice", async () => {
    const { user, onChanged, onPlace } = renderDay({
      assignments: [
        slot("a1", "profile-1", "Testperson Eins", "08:00", "12:00"),
      ],
    });

    await choose(user, "Kind krank");
    await user.type(screen.getByPlaceholderText("Notiz (optional)…"), "Test");
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(
      screen.getByRole("button", { name: "Zuweisung" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    expect(await screen.findByText("Weiter")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Weiter")).toBeNull());

    await user.click(screen.getByRole("button", { name: ADD }));
    expect(
      await screen.findByRole("button", { name: "Zuweisung" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Weiter")).toBeNull();

    for (const action of Object.values(actions)) {
      // The two reads of "Wer springt ein?".
      if (action === actions.listBusyTimesAction) continue;
      if (action === actions.listSickSchoolAssistantsAction) continue;
      expect(action).not.toHaveBeenCalled();
    }
    expect(onChanged).not.toHaveBeenCalled();
    expect(onPlace).not.toHaveBeenCalled();
  });
});

// The "+" of a day (decided 2026-12-24): four entries with the legend's
// icons and colours. Zuweisung and Vertretung ask who, then the calendar
// waits for a tap on the day's Stundenplan (onPlace; the tap itself is in
// placing.test.tsx). The two sick entries save the existing sick days.
describe("the “+” menu", () => {
  it("offers the four entries in the legend's order", async () => {
    const { user } = renderDay();
    await user.click(screen.getByRole("button", { name: ADD }));
    const menu = within(
      await screen.findByRole("group", { name: "Hinzufügen" }),
    );
    expect(menu.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Zuweisung",
      "Vertretung",
      "Schulbegleiter krank",
      "Kind krank",
    ]);
  });

  it("asks for whom a Zuweisung is, then hands the choice to the calendar to tap, saving nothing", async () => {
    const { user, onPlace } = renderDay({
      daySchedules: [
        { id: "s1", weekday: WEEKDAY, startTime: "08:00", endTime: "12:00" },
      ],
    });
    await choose(user, "Zuweisung");
    expect(screen.getByText("Für wen?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(
      screen.getByText("Bitte einen Schulbegleiter wählen."),
    ).toBeInTheDocument();
    expect(onPlace).not.toHaveBeenCalled();

    await pick(user, "Testperson Zwei");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(onPlace).toHaveBeenCalledWith({
      kind: "assignment",
      person: { id: "profile-2", name: "Testperson Zwei" },
    });
    await waitFor(() => expect(screen.queryByText("Für wen?")).toBeNull());
    expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
  });

  // A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24):
  // without one on the date, "+" says so up front instead of placing.
  it("says a Zuweisung needs a Stundenplan on a date without one, and opens the Wochenstundenplan", async () => {
    const { user, onPlace, onOpenWeeklyPlan } = renderDay({ hasPlan: false });
    await choose(user, "Zuweisung");

    expect(
      screen.getByText("Für Testkind Eins gibt es noch keinen Stundenplan.", {
        exact: false,
      }),
    ).toHaveTextContent(
      "Für Testkind Eins gibt es noch keinen Stundenplan. Eine Zuweisung braucht einen Stundenplan.",
    );
    expect(screen.queryByText("Für wen?")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Stundenplan anlegen" }),
    );

    expect(onOpenWeeklyPlan).toHaveBeenCalledTimes(1);
    expect(onPlace).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Stundenplan anlegen" }),
      ).toBeNull(),
    );
  });

  it("says so for a Vertretung on a day whose Stundenplan has no lessons, instead of a dead end", async () => {
    const { user, onPlace } = renderDay({
      hasPlan: true,
      daySchedules: [],
      assignments: [
        {
          id: "assignment-1",
          profileId: "profile-1",
          userId: null,
          userName: "Testperson Eins",
          weekday: WEEKDAY,
          startTime: null,
          endTime: null,
          source: "plan",
        },
      ],
    });
    await choose(user, "Vertretung");

    expect(
      screen.getByText("An diesem Tag hat Testkind Eins keinen Stundenplan.", {
        exact: false,
      }),
    ).toHaveTextContent(
      "An diesem Tag hat Testkind Eins keinen Stundenplan. Eine Vertretung übernimmt Zeit im Stundenplan.",
    );
    expect(screen.queryByText("Wer springt ein?")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(screen.getByRole("button", { name: "Vertretung" })).toBeVisible();
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("asks “Wer springt ein?” for a Vertretung, free people first, then hands it to the calendar", async () => {
    actions.listBusyTimesAction.mockResolvedValue({
      ok: true,
      data: [
        {
          profileId: "profile-2",
          childName: "Ida Winter",
          start: "09:00",
          end: "10:00",
        },
      ],
    });
    const { user, onPlace } = renderDay({
      assignments: [slot("a1", "profile-1", "Testperson Eins", null, null)],
      daySchedules: [
        { id: "s1", weekday: WEEKDAY, startTime: "08:00", endTime: "12:00" },
      ],
    });
    await choose(user, "Vertretung");
    expect(actions.listBusyTimesAction).toHaveBeenCalledWith(CHILD_ID, DATE);
    await user.click(screen.getByRole("combobox"));
    await waitFor(() =>
      expect(screen.getByText("Schon eingeplant")).toBeInTheDocument(),
    );
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Testperson Eins",
      "Testperson Drei",
      "Testperson Zweihat 09:00–10:00 bei Ida Winter",
    ]);
    await user.click(screen.getByRole("option", { name: /Testperson Drei/ }));
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(onPlace).toHaveBeenCalledWith({
      kind: "vertretung",
      person: { id: "profile-3", name: "Testperson Drei" },
    });
    expect(actions.createVertretungAction).not.toHaveBeenCalled();
  });

  it("says there is nobody to stand in for on a day without a Zuweisung", async () => {
    const { user, onPlace } = renderDay();
    await choose(user, "Vertretung");
    expect(
      screen.getByText(/An diesem Tag ist niemand zugewiesen/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Weiter" })).toBeNull();
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("is not offered while the calendar waits for a tap", () => {
    renderDay({
      placing: {
        kind: "assignment",
        date: "2026-10-23",
        person: { id: "profile-2", name: "Testperson Zwei" },
        onDone: vi.fn(),
      },
    });
    expect(screen.getByRole("button", { name: ADD })).toBeDisabled();
  });

  describe("Schulbegleiter krank", () => {
    it("preselects the only person assigned that day and saves their sick day for this date", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "12:00"),
        ],
      });
      await choose(user, "Schulbegleiter krank");
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Eins");
      await user.type(screen.getByLabelText("Notiz"), "  Fieber  ");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      await waitFor(() =>
        expect(actions.createSickDayAsAdminAction).toHaveBeenCalledWith({
          profileId: "profile-1",
          date: DATE,
          note: "Fieber",
        }),
      );
      expect(actions.listSickDaysForSchoolAssistantAction).toHaveBeenCalledWith(
        "profile-1",
        2026,
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith(
        "Krankheitstag eingetragen. Er zählt, sobald die Schulbegleitung ihn bestätigt hat.",
      );
    });

    it("lists the people assigned that day first, and offers nobody whose invitation is open", async () => {
      const { user } = renderDay({
        assignments: [
          slot("a1", "profile-2", "Testperson Zwei", "08:00", "10:00"),
          slot("a2", "profile-1", "Testperson Eins", "10:00", "12:00"),
        ],
        schoolAssistantOptions: [...SCHOOL_ASSISTANTS.slice(0, 2), INVITED],
      });
      await choose(user, "Schulbegleiter krank");
      // Two assigned: nobody is chosen for the admin.
      const field = screen.getByRole("combobox");
      expect(field).toHaveTextContent("Schulbegleiter wählen");
      await user.click(field);
      expect(
        (await screen.findAllByRole("option")).map((o) => o.textContent),
      ).toEqual([
        "Testperson Eins",
        "Testperson Zwei",
        "Testperson Drei (Einladung offen)",
      ]);
      expect(screen.getByText("An diesem Tag zugewiesen")).toBeInTheDocument();
      expect(
        screen.getByRole("option", { name: /Testperson Drei/ }),
      ).toHaveAttribute("aria-disabled", "true");
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));
      expect(
        await screen.findByText("Bitte wählen, wer krank ist."),
      ).toBeInTheDocument();
      expect(actions.createSickDayAsAdminAction).not.toHaveBeenCalled();
    });

    it("warns when the month is handed over already, and still saves", async () => {
      actions.listSickDaysForSchoolAssistantAction.mockResolvedValue({
        ok: true,
        data: { sickDays: [], handedOverMonths: [{ year: 2026, month: 10 }] },
      });
      const { user } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "12:00"),
        ],
      });
      await choose(user, "Schulbegleiter krank");
      expect(
        await screen.findByText(
          "Der Oktober 2026 ist bereits an die Lehrkraft übergeben. Der Krankheitstag ist in der unterschriebenen Monatssumme nicht enthalten.",
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Anlegen" }));
      await waitFor(() =>
        expect(actions.createSickDayAsAdminAction).toHaveBeenCalled(),
      );
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      actions.createSickDayAsAdminAction.mockResolvedValueOnce({
        ok: false,
        error: "Für diesen Tag gibt es schon einen Krankheitstag.",
      });
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "12:00"),
        ],
      });
      await choose(user, "Schulbegleiter krank");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));
      expect(
        await screen.findByText(
          "Für diesen Tag gibt es schon einen Krankheitstag.",
        ),
      ).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
    });
  });
});

// A Zuweisung without a place in a block (no Stundenplan, say) is tapped as
// its chip while the calendar waits for a Vertretung's tap.
describe("placing a Vertretung on a chip", () => {
  const eins = slot("a1", "profile-1", "Testperson Eins", null, null);
  const placing = (): Placing => ({
    kind: "vertretung",
    date: DATE,
    person: { id: "profile-2", name: "Testperson Zwei" },
    onDone: vi.fn(),
  });

  it("opens the card for the person whose chip it is, and saves for all of their time", async () => {
    const p = placing();
    const { user, onChanged } = renderDay({ assignments: [eins], placing: p });

    await user.click(
      screen.getByRole("button", {
        name: /^Zuweisung Testperson Eins, Ganzer Tag.*: hier eintragen$/,
      }),
    );
    expect(
      await screen.findByText(
        "Testperson Zwei vertritt Testperson Eins · Zeit nicht bekannt",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-2",
        replacedProfileId: "profile-1",
        date: DATE,
        startTime: null,
        endTime: null,
      }),
    );
    expect(p.onDone).toHaveBeenCalled();
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("asks who steps in again when “ändern” makes the substitute the one who is out", async () => {
    const { user } = renderDay({
      assignments: [
        eins,
        slot("a2", "profile-2", "Testperson Zwei", null, null),
      ],
      placing: placing(),
    });
    await user.click(
      screen.getByRole("button", {
        name: /^Zuweisung Testperson Eins, Ganzer Tag.*: hier eintragen$/,
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Wer fällt aus? Testperson Eins ändern",
      }),
    );
    await user.click(screen.getByRole("radio", { name: /Testperson Zwei/ }));

    expect(screen.getByRole("combobox")).toHaveTextContent("Wer springt ein?");
    await user.click(screen.getByRole("button", { name: "Anlegen" }));
    expect(
      await screen.findByText("Bitte den Vertreter wählen."),
    ).toBeInTheDocument();
    expect(actions.createVertretungAction).not.toHaveBeenCalled();
  });

  it("leaves the substitute's own chip and the Vertretungen untappable", () => {
    renderDay({
      assignments: [slot("a2", "profile-2", "Testperson Zwei", null, null)],
      vertretungen: [vertretungBlock()],
      placing: placing(),
    });
    expect(
      screen.getByRole("button", { name: /^Zuweisung Testperson Zwei/ }),
    ).toBeDisabled();
    expect(vertretungChip("Testperson Eins")).toBeDisabled();
  });
});

describe("a Zuweisung from a day that was changed on its own", () => {
  const window = (
    id: string,
    startTime: string,
    endTime: string,
    source: "day" | "plan",
  ): SerializedAssignment => ({
    id,
    profileId: "profile-1",
    userId: null,
    userName: "Testperson Eins",
    weekday: WEEKDAY,
    startTime,
    endTime,
    source,
  });

  async function fillInTimes(
    user: ReturnType<typeof userEvent.setup>,
    from: string,
    to: string,
  ) {
    const whole = screen.getByRole("checkbox", { name: /Ganzer Tag/ });
    if (whole.getAttribute("aria-checked") === "true") await user.click(whole);
    fireEvent.change(screen.getByLabelText("Von"), { target: { value: from } });
    fireEvent.change(screen.getByLabelText("Bis"), { target: { value: to } });
  }

  it("keeps the weekly times when one is added from the date on, and names them", async () => {
    const { user } = renderAssignmentForm({
      assignments: [],
      weeklyAssignments: [window("w1", "08:00", "10:00", "plan")],
    });
    await pick(user, "Testperson Eins");
    await fillInTimes(user, "10:00", "12:00");
    await user.click(screen.getByRole("radio", { name: /Ab diesem Datum/ }));

    expect(
      screen.getByText(/weicht von der wöchentlichen Zuweisung ab/),
    ).toHaveTextContent("gilt jeden Donnerstag: 08:00–10:00, 10:00–12:00.");
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "from",
        blocks: [
          { startTime: "08:00", endTime: "10:00" },
          { startTime: "10:00", endTime: "12:00" },
        ],
      }),
    );
  });

  it("replaces only the weekly time the changed one stands for", async () => {
    const { user } = renderDay({
      assignments: [window("d1", "08:00", "09:00", "day")],
      weeklyAssignments: [
        window("w1", "08:00", "10:00", "plan"),
        window("w2", "11:00", "12:00", "plan"),
      ],
    });
    await user.click(screen.getByText("Testperson Eins 08:00–09:00"));
    await user.click(
      await screen.findByRole("radio", { name: /Ab diesem Datum/ }),
    );
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "from",
        blocks: [
          { startTime: "11:00", endTime: "12:00" },
          { startTime: "08:00", endTime: "09:00" },
        ],
      }),
    );
  });
});

describe("a day without lessons", () => {
  it("greys out who is assigned", async () => {
    renderDay({
      hasPlan: true,
      daySchedules: [],
      assignments: [
        {
          id: "a1",
          profileId: "profile-1",
          userId: null,
          userName: "Testperson Eins",
          weekday: WEEKDAY,
          startTime: "08:00",
          endTime: "12:00",
          source: "plan",
        },
      ],
    });
    expect(
      screen.getByText("Testperson Eins 08:00–12:00").closest("[title]"),
    ).toHaveAttribute(
      "title",
      expect.stringMatching(/außerhalb des Stundenplans/),
    );
  });
});
