import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { currentMonthInBerlin, todayIsoBerlin } from "@/lib/dates";
import {
  answer,
  findQuestion,
  questionText,
} from "../../../../tests/confirm-dialog";

// A Schulbegleiter's own sick days on their page (decided 2026-12-21): the
// admin enters them, changes their day and note, deletes them and takes back
// a correction the Schulbegleiter has not confirmed yet. The Server Actions
// are mocks that return an ActionResult like the real ones.
const actions = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  takeBack: vi.fn(),
}));
vi.mock("@/features/children/actions", () => ({
  listSickDaysForSchoolAssistantAction: actions.list,
  createSickDayAsAdminAction: actions.create,
  updateSickDayAsAdminAction: actions.update,
  deleteWorkEventAsAdminAction: actions.remove,
  takeBackCorrectionAsAdminAction: actions.takeBack,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { SchoolAssistantSickDays } from "./school-assistant-sick-days";

const PROFILE_ID = "profile-1";
const NAME = "Alex Beispiel";
const YEAR = currentMonthInBerlin().year;

type Row = {
  id: string;
  version: string;
  date: string;
  note: string | null;
  signed: boolean;
  isCorrection: boolean;
  canTakeBackCorrection: boolean;
};

const SIGNED: Row = {
  id: "sick-signed",
  version: "2026-11-02T10:00:00.000Z",
  date: `${YEAR}-03-02`,
  note: "Grippe",
  signed: true,
  isCorrection: false,
  canTakeBackCorrection: false,
};
const ENTERED: Row = {
  id: "sick-entered",
  version: "2026-11-03T10:00:00.000Z",
  date: `${YEAR}-03-03`,
  note: null,
  signed: false,
  isCorrection: false,
  canTakeBackCorrection: false,
};
const CORRECTION: Row = {
  id: "sick-correction",
  version: "2026-11-04T10:00:00.000Z",
  date: `${YEAR}-03-05`,
  note: null,
  signed: false,
  isCorrection: true,
  canTakeBackCorrection: true,
};
// A correction whose signed original can't come back (another sick day was
// entered for its day since): it offers "Löschen", not the take-back.
const STUCK_CORRECTION: Row = {
  ...CORRECTION,
  id: "sick-stuck",
  date: `${YEAR}-03-06`,
  canTakeBackCorrection: false,
};
/** March of the year shown, handed over to the teacher. */
const MARCH_HANDED_OVER = [{ year: YEAR, month: 3 }];

function listed(
  sickDays: Row[] = [SIGNED, ENTERED, CORRECTION],
  handedOverMonths: { year: number; month: number }[] = [],
) {
  return { ok: true, data: { sickDays, handedOverMonths } };
}

const done: ActionResult<{ success: true }> = {
  ok: true,
  data: { success: true },
};

function renderList() {
  render(
    <SchoolAssistantSickDays
      profileId={PROFILE_ID}
      name={NAME}
    />,
  );
}

const list = () =>
  screen.findByRole("list", { name: `Krankheitstage ${YEAR}` });
const row = async (text: string) =>
  within(await list())
    .getByText(text)
    .closest("li")!;

beforeEach(() => {
  vi.clearAllMocks();
  actions.list.mockResolvedValue(listed());
  actions.create.mockResolvedValue(done);
  actions.update.mockResolvedValue(done);
  actions.remove.mockResolvedValue(done);
  actions.takeBack.mockResolvedValue(done);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SchoolAssistantSickDays: the list", () => {
  it("lists the year's sick days with their state, and offers what fits each", async () => {
    renderList();

    expect(screen.getByText("Laden…")).toBeInTheDocument();
    const items = within(await list()).getAllByRole("listitem");
    expect(actions.list).toHaveBeenCalledWith(PROFILE_ID, YEAR);
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("UnterschriebenGrippe");
    expect(items[1]).toHaveTextContent("Unterschrift ausstehend");
    expect(items[2]).toHaveTextContent("Korrektur · Unterschrift ausstehend");
    // A correction is taken back, not deleted: deleting it would leave the
    // signed original withdrawn too.
    expect(
      within(items[2]).getByRole("button", {
        name: `Korrektur am 05.03.${YEAR} zurücknehmen`,
      }),
    ).toBeInTheDocument();
    expect(
      within(items[2]).queryByRole("button", { name: /löschen/ }),
    ).not.toBeInTheDocument();
    expect(
      within(items[0]).getByRole("button", {
        name: `Krankheitstag am 02.03.${YEAR} löschen`,
      }),
    ).toBeInTheDocument();
  });

  it("labels a correction that can't be taken back as one, and says before deleting it that the original stays withdrawn", async () => {
    actions.list.mockResolvedValue(listed([STUCK_CORRECTION]));
    const user = userEvent.setup();
    renderList();

    const stuck = within(await list()).getByRole("listitem");
    expect(stuck).toHaveTextContent("Korrektur · Unterschrift ausstehend");
    expect(
      within(stuck).queryByRole("button", { name: /zurücknehmen/ }),
    ).not.toBeInTheDocument();
    await user.click(
      within(stuck).getByRole("button", {
        name: `Korrektur am 06.03.${YEAR} löschen`,
      }),
    );

    const question = await findQuestion(`Korrektur am 06.03.${YEAR} löschen?`);
    expect(questionText(question)).toBe(
      "Der ursprüngliche, unterschriebene Krankheitstag bleibt dabei zurückgezogen: Er lässt sich nicht zurückholen, etwa weil für seinen Tag inzwischen ein anderer Krankheitstag eingetragen ist.",
    );
    await answer(user, question, "Löschen");
    await waitFor(() =>
      expect(actions.remove).toHaveBeenCalledWith(STUCK_CORRECTION.id),
    );
  });

  it("says so when the year has none", async () => {
    actions.list.mockResolvedValue(listed([]));
    renderList();

    expect(
      await screen.findByText(`Keine Krankheitstage im Jahr ${YEAR}.`),
    ).toBeInTheDocument();
  });

  it("explains that sick days wait for the accepted invitation", async () => {
    actions.list.mockResolvedValue({ ok: true, data: null });
    renderList();

    expect(
      await screen.findByText(/sobald die Schulbegleitung ihre Einladung/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Krankheitstag eintragen/ }),
    ).not.toBeInTheDocument();
  });

  it("shows the server's message when the list can't be loaded", async () => {
    actions.list.mockResolvedValue({ ok: false, error: "Nicht erlaubt." });
    renderList();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nicht erlaubt.",
    );
  });

  it("loads the year before and after", async () => {
    const user = userEvent.setup();
    renderList();
    await list();

    await user.click(screen.getByRole("button", { name: "Vorheriges Jahr" }));
    await waitFor(() =>
      expect(actions.list).toHaveBeenLastCalledWith(PROFILE_ID, YEAR - 1),
    );
    await user.click(screen.getByRole("button", { name: "Nächstes Jahr" }));
    await waitFor(() =>
      expect(actions.list).toHaveBeenLastCalledWith(PROFILE_ID, YEAR),
    );
  });
});

describe("SchoolAssistantSickDays: entering and changing", () => {
  it("enters a sick day for today by default, with a note", async () => {
    const user = userEvent.setup();
    renderList();
    await list();

    await user.click(
      screen.getByRole("button", { name: "Krankheitstag eintragen" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Krankheitstag eintragen",
    });
    expect(dialog).toHaveAccessibleDescription(
      `${NAME} muss den Krankheitstag in der App bestätigen. Erst dann zählt er.`,
    );
    expect(within(dialog).getByLabelText("Datum")).toHaveValue(
      todayIsoBerlin(),
    );
    const note = within(dialog).getByLabelText("Hinweis (optional)");
    expect(note).toHaveAttribute("maxLength", "191");
    await user.type(note, "Attest folgt");
    await user.click(within(dialog).getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(actions.create).toHaveBeenCalledWith({
        profileId: PROFILE_ID,
        date: todayIsoBerlin(),
        note: "Attest folgt",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Krankheitstag eingetragen. Er zählt, sobald die Schulbegleitung ihn bestätigt hat.",
    );
    await waitFor(() => expect(actions.list).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("dialog", { name: "Krankheitstag eintragen" }),
    ).not.toBeInTheDocument();
  });

  it("shows the year of a sick day entered in another year", async () => {
    const user = userEvent.setup();
    renderList();
    await list();

    await user.click(
      screen.getByRole("button", { name: "Krankheitstag eintragen" }),
    );
    fireEvent.change(screen.getByLabelText("Datum"), {
      target: { value: `${YEAR + 1}-01-04` },
    });
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(actions.list).toHaveBeenLastCalledWith(PROFILE_ID, YEAR + 1),
    );
  });

  // Like the restore's warning (#518): the sick day is not in the month sum
  // the teacher signed. A warning only, the save stays allowed.
  it("warns, without blocking, when the day lies in a month already handed over", async () => {
    actions.list.mockResolvedValue(listed(undefined, MARCH_HANDED_OVER));
    const user = userEvent.setup();
    renderList();
    await list();

    await user.click(
      screen.getByRole("button", { name: "Krankheitstag eintragen" }),
    );
    const date = screen.getByLabelText("Datum");
    fireEvent.change(date, { target: { value: `${YEAR}-04-01` } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    fireEvent.change(date, { target: { value: `${YEAR}-03-20` } });

    const warning = `Der März ${YEAR} ist bereits an die Lehrkraft übergeben. Der Krankheitstag ist in der unterschriebenen Monatssumme nicht enthalten.`;
    expect(screen.getByRole("status")).toHaveTextContent(warning);
    expect(date).toHaveAccessibleDescription(warning);
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() =>
      expect(actions.create).toHaveBeenCalledWith({
        profileId: PROFILE_ID,
        date: `${YEAR}-03-20`,
        note: "",
      }),
    );
  });

  it("warns too when a change moves a sick day from another month into a handed-over one", async () => {
    // April is handed over; the signed sick day lies on 2 March.
    actions.list.mockResolvedValue(
      listed(undefined, [{ year: YEAR, month: 4 }]),
    );
    const user = userEvent.setup();
    renderList();

    await user.click(
      within(await row("Grippe")).getByRole("button", { name: /bearbeiten/ }),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const date = screen.getByLabelText("Datum");
    fireEvent.change(date, { target: { value: `${YEAR}-04-07` } });

    expect(screen.getByRole("status")).toHaveTextContent(
      `Der April ${YEAR} ist bereits an die Lehrkraft übergeben. Der Krankheitstag ist in der unterschriebenen Monatssumme nicht enthalten.`,
    );
    fireEvent.change(date, { target: { value: "" } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  // A sick day that was in the month at its hand-over was signed then (an
  // unsigned one holds the hand-over back), so it is in the signed sum.
  it("doesn't warn when a change keeps a sick day in its handed-over month", async () => {
    actions.list.mockResolvedValue(listed(undefined, MARCH_HANDED_OVER));
    const user = userEvent.setup();
    renderList();

    await user.click(
      within(await row("Grippe")).getByRole("button", { name: /bearbeiten/ }),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Datum"), {
      target: { value: `${YEAR}-03-09` },
    });
    fireEvent.change(screen.getByLabelText("Hinweis (optional)"), {
      target: { value: "Grippe, Attest liegt vor" },
    });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() =>
      expect(actions.update).toHaveBeenCalledWith(SIGNED.id, {
        version: SIGNED.version,
        date: `${YEAR}-03-09`,
        note: "Grippe, Attest liegt vor",
      }),
    );
  });

  it("keeps the dialog open with the server's message when entering is refused", async () => {
    const refusal =
      "Die Schulbegleitung ist für diesen Tag bereits krank gemeldet. Der vorhandene Krankheitstag bleibt unverändert.";
    actions.create.mockResolvedValue({ ok: false, error: refusal });
    const user = userEvent.setup();
    renderList();
    await list();

    await user.click(
      screen.getByRole("button", { name: "Krankheitstag eintragen" }),
    );
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
    expect(
      screen.getByRole("dialog", { name: "Krankheitstag eintragen" }),
    ).toBeVisible();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("changes a signed sick day's day and note, with the version it showed", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(
      within(await row("Grippe")).getByRole("button", {
        name: `Krankheitstag am 02.03.${YEAR} bearbeiten`,
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Krankheitstag bearbeiten",
    });
    expect(dialog).toHaveAccessibleDescription(
      `Die Änderung zählt erst, wenn ${NAME} sie in der App bestätigt. Lehnt ${NAME} sie ab, gilt der bisherige, unterschriebene Krankheitstag wieder.`,
    );
    expect(within(dialog).getByLabelText("Datum")).toHaveValue(SIGNED.date);
    const note = within(dialog).getByLabelText("Hinweis (optional)");
    expect(note).toHaveValue("Grippe");
    fireEvent.change(within(dialog).getByLabelText("Datum"), {
      target: { value: `${YEAR}-03-04` },
    });
    await user.clear(note);
    await user.click(within(dialog).getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(actions.update).toHaveBeenCalledWith(SIGNED.id, {
        version: SIGNED.version,
        date: `${YEAR}-03-04`,
        note: "",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Krankheitstag geändert. Er zählt, sobald die Schulbegleitung die Änderung bestätigt hat.",
    );
    await waitFor(() => expect(actions.list).toHaveBeenCalledTimes(2));
  });

  it("tells an unsigned sick day's change that the Schulbegleiter still confirms it", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(
      within((await list()).querySelectorAll("li")[1] as HTMLElement).getByRole(
        "button",
        { name: /bearbeiten/ },
      ),
    );

    expect(
      screen.getByRole("dialog", { name: "Krankheitstag bearbeiten" }),
    ).toHaveAccessibleDescription(
      `${NAME} muss den Krankheitstag in der App bestätigen. Erst dann zählt er.`,
    );
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(
      screen.queryByRole("dialog", { name: "Krankheitstag bearbeiten" }),
    ).not.toBeInTheDocument();
  });
});

// The questions are the app's own dialog, never the browser's box (decided
// 2026-12-24).
describe("SchoolAssistantSickDays: deleting and taking back", () => {
  it("deletes a sick day after asking", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(
      within(await row("Grippe")).getByRole("button", { name: /löschen/ }),
    );

    const question = await findQuestion("Krankheitstag löschen?");
    expect(questionText(question)).toBe(
      `Krankheitstag am 02.03.${YEAR} löschen?`,
    );
    expect(actions.remove).not.toHaveBeenCalled();
    await answer(user, question, "Löschen");
    await waitFor(() => expect(actions.remove).toHaveBeenCalledWith(SIGNED.id));
    expect(toast.success).toHaveBeenCalledWith("Krankheitstag gelöscht.");
    await waitFor(() => expect(actions.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(question).not.toBeInTheDocument());
  });

  it("deletes nothing when the admin cancels, and shows a refusal with the question still open", async () => {
    const user = userEvent.setup();
    renderList();
    const signed = await row("Grippe");

    await user.click(within(signed).getByRole("button", { name: /löschen/ }));
    const cancelled = await findQuestion("Krankheitstag löschen?");
    await answer(user, cancelled, "Abbrechen");
    await waitFor(() => expect(cancelled).not.toBeInTheDocument());
    expect(actions.remove).not.toHaveBeenCalled();

    actions.remove.mockResolvedValue({ ok: false, error: "Nein." });
    await user.click(within(signed).getByRole("button", { name: /löschen/ }));
    const refused = await findQuestion("Krankheitstag löschen?");
    await answer(user, refused, "Löschen");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nein."));
    expect(toast.success).not.toHaveBeenCalled();
    expect(refused).toBeInTheDocument();
  });

  it("takes back a correction after asking", async () => {
    const user = userEvent.setup();
    renderList();
    const items = within(await list()).getAllByRole("listitem");

    await user.click(
      within(items[2]).getByRole("button", { name: /zurücknehmen/ }),
    );

    const question = await findQuestion("Korrektur zurücknehmen?");
    expect(questionText(question)).toBe(
      `Die Änderung wird verworfen. Der ursprüngliche, unterschriebene Krankheitstag gilt wieder; ${NAME} muss nichts neu bestätigen.`,
    );
    expect(actions.takeBack).not.toHaveBeenCalled();
    await answer(user, question, "Zurücknehmen");
    await waitFor(() =>
      expect(actions.takeBack).toHaveBeenCalledWith(CORRECTION.id),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Korrektur zurückgenommen. Der ursprüngliche, unterschriebene Krankheitstag gilt wieder.",
    );
    await waitFor(() => expect(actions.list).toHaveBeenCalledTimes(2));
  });

  it("takes back nothing when the admin cancels, and shows a refusal with the question still open", async () => {
    const user = userEvent.setup();
    renderList();
    const items = within(await list()).getAllByRole("listitem");
    const takeBack = within(items[2]).getByRole("button", {
      name: /zurücknehmen/,
    });

    await user.click(takeBack);
    const cancelled = await findQuestion("Korrektur zurücknehmen?");
    await answer(user, cancelled, "Abbrechen");
    await waitFor(() => expect(cancelled).not.toBeInTheDocument());
    expect(actions.takeBack).not.toHaveBeenCalled();

    actions.takeBack.mockResolvedValue({
      ok: false,
      error: "Schon bestätigt.",
    });
    await user.click(takeBack);
    const refused = await findQuestion("Korrektur zurücknehmen?");
    await answer(user, refused, "Zurücknehmen");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Schon bestätigt."),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(refused).toBeInTheDocument();
  });
});
