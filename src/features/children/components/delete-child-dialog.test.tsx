import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import {
  CHILD_DELETION_CONFIRMATION_MISMATCH,
  CHILD_DELETION_CONFIRMATION_PHRASE,
  CHILD_NOT_FOUND,
  linkedDeleteChildId,
  type ChildDeletion,
  type ChildDeletionSummary,
} from "../schemas";
import type { SerializedChild } from "../serialize";

// The dialog that deletes a child (#422): what goes with the child, what
// stays without it and the hours no export bills any more, and the typed
// sentence. The server's side: tests/db/children-delete-entries.test.ts.

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
const searchParams = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/admin/children",
  useSearchParams: () => searchParams.current,
}));

const deleteChild = vi.hoisted(() =>
  vi.fn<
    (
      id: string,
      input?: { confirmation?: string },
    ) => Promise<ActionResult<{ success: true }>>
  >(),
);
vi.mock("../actions", () => ({ deleteChildAction: deleteChild }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import { ChildrenTable } from "./children-table";
import { DeleteChildDialog } from "./delete-child-dialog";

const CHILD_ID = "child-1";
const NAME = "Mia Beispiel";
const CONFIRM_LABEL = "Zum Bestätigen diesen Satz eintippen:";

const EVERYTHING: ChildDeletionSummary = {
  months: [
    { month: "2026-10-01", signedMinutes: 330, unsignedMinutes: 90 },
    { month: "2026-11-01", signedMinutes: 410, unsignedMinutes: 0 },
  ],
  entries: { total: 1234, deleted: 12 },
  assignments: 2,
  scheduleEntries: 3,
  sickDays: 2,
  vertretungen: 4,
  requests: { total: 2, open: 1 },
  requiresTypedConfirmation: true,
};

const NOTHING: ChildDeletionSummary = {
  months: [],
  entries: { total: 0, deleted: 0 },
  assignments: 0,
  scheduleEntries: 0,
  sickDays: 0,
  vertretungen: 0,
  requests: { total: 0, open: 0 },
  requiresTypedConfirmation: false,
};

function renderDialog(summary: ChildDeletionSummary | null | undefined) {
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  const view = render(
    <DeleteChildDialog
      open
      onOpenChange={onOpenChange}
      childId={CHILD_ID}
      childName={NAME}
      summary={summary}
    />,
  );
  function rerenderWith(next: ChildDeletionSummary | null | undefined) {
    view.rerender(
      <DeleteChildDialog
        open
        onOpenChange={onOpenChange}
        childId={CHILD_ID}
        childName={NAME}
        summary={next}
      />,
    );
  }
  return { user, onOpenChange, rerenderWith };
}

const dialog = () => screen.getByRole("dialog", { name: "Kind löschen?" });
const deleteButton = () =>
  within(dialog()).getByRole("button", { name: "Löschen" });

/** The items of each list in the dialog, as text. */
function lists() {
  return within(dialog())
    .queryAllByRole("list")
    .map((list) =>
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    );
}

/** The rows of the hours table, as text per cell. */
function hourRows() {
  return within(dialog())
    .getAllByRole("row")
    .map((row) => [...row.children].map((cell) => cell.textContent));
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.current = new URLSearchParams();
  deleteChild.mockResolvedValue({ ok: true, data: { success: true } });
});

describe("DeleteChildDialog: what the deletion does", () => {
  it("lists what goes with the child, what stays without it, and the hours per month", () => {
    renderDialog(EVERYTHING);

    expect(dialog()).toHaveTextContent(`${NAME} wird gelöscht.`);
    expect(dialog()).toHaveTextContent("Mit dem Kind werden gelöscht:");
    expect(dialog()).toHaveTextContent(
      "Bleiben gespeichert, gehören danach aber zu keinem Kind mehr:",
    );
    expect(lists()).toEqual([
      [
        "2 Zuweisungen",
        "3 Stundenplan-Einträge",
        "2 Krankheitstage",
        "4 geplante Vertretungen",
      ],
      [
        "1.234 Einträge, davon 12 gelöscht",
        "2 Anträge auf Vertretung oder indirekte Leistung, davon 1 offen",
      ],
    ]);
    expect(dialog()).toHaveTextContent(
      "Für diese Stunden kann danach kein Einsatznachweis mehr erstellt werden:",
    );
    expect(dialog()).toHaveTextContent(
      "Bereits erstellte Einsatznachweise bleiben gültig. Einsatznachweise für Monate, die noch abgerechnet werden müssen, deshalb vorher erstellen.",
    );
    expect(hourRows()).toEqual([
      ["Monat", "Unterschrieben", "Nicht unterschrieben"],
      ["Oktober 2026", "5,5 Std.", "1,5 Std."],
      ["November 2026", "6,83 Std.", "–"],
      ["Gesamt", "12,33 Std.", "1,5 Std."],
    ]);
    expect(dialog()).toHaveTextContent(
      "Das kann nicht rückgängig gemacht werden.",
    );
  });

  it("uses the singular for one of each, and shows no total for one month", () => {
    renderDialog({
      months: [{ month: "2026-11-01", signedMinutes: 60, unsignedMinutes: 0 }],
      entries: { total: 1, deleted: 0 },
      assignments: 1,
      scheduleEntries: 1,
      sickDays: 1,
      vertretungen: 1,
      requests: { total: 1, open: 0 },
      requiresTypedConfirmation: true,
    });

    expect(lists()).toEqual([
      [
        "1 Zuweisung",
        "1 Stundenplan-Eintrag",
        "1 Krankheitstag",
        "1 geplante Vertretung",
      ],
      ["1 Eintrag", "1 Antrag auf Vertretung oder indirekte Leistung"],
    ]);
    expect(hourRows()).toEqual([
      ["Monat", "Unterschrieben", "Nicht unterschrieben"],
      ["November 2026", "1 Std.", "–"],
    ]);
  });

  it("lists only what is there: a child with only a sick day has no entries and no hours", () => {
    renderDialog({ ...NOTHING, sickDays: 1, requiresTypedConfirmation: true });

    expect(lists()).toEqual([["1 Krankheitstag"]]);
    expect(within(dialog()).queryByRole("table")).not.toBeInTheDocument();
    expect(dialog()).not.toHaveTextContent("Bleiben gespeichert");
    expect(within(dialog()).getByLabelText(CONFIRM_LABEL)).toBeVisible();
  });

  it("lists only what stays when the child's plan is already gone", () => {
    renderDialog({
      ...NOTHING,
      months: [{ month: "2026-11-01", signedMinutes: 0, unsignedMinutes: 30 }],
      entries: { total: 1, deleted: 0 },
      requiresTypedConfirmation: true,
    });

    expect(dialog()).not.toHaveTextContent("Mit dem Kind werden gelöscht:");
    expect(lists()).toEqual([["1 Eintrag"]]);
    expect(hourRows()).toEqual([
      ["Monat", "Unterschrieben", "Nicht unterschrieben"],
      ["November 2026", "–", "0,5 Std."],
    ]);
  });

  it("shows a placeholder until the page has loaded the summary, and nothing can be deleted before", () => {
    const { rerenderWith } = renderDialog(undefined);

    expect(
      within(dialog()).getByLabelText("Übersicht wird geladen"),
    ).toBeInTheDocument();
    expect(deleteButton()).toBeDisabled();

    rerenderWith(EVERYTHING);

    expect(
      within(dialog()).queryByLabelText("Übersicht wird geladen"),
    ).not.toBeInTheDocument();
    expect(within(dialog()).getByLabelText(CONFIRM_LABEL)).toBeVisible();
  });

  it("says when the child is gone, and nothing can be deleted", () => {
    renderDialog(null);

    expect(within(dialog()).getByRole("alert")).toHaveTextContent(
      "Das Kind wurde nicht gefunden.",
    );
    expect(deleteButton()).toBeDisabled();
  });
});

describe("DeleteChildDialog: the typed sentence", () => {
  it("deletes only after the exact sentence is typed, and sends it to the server", async () => {
    const { user, onOpenChange } = renderDialog(EVERYTHING);
    const input = within(dialog()).getByLabelText(CONFIRM_LABEL);
    expect(input).toHaveAccessibleDescription(
      CHILD_DELETION_CONFIRMATION_PHRASE,
    );
    expect(deleteButton()).toBeDisabled();

    // A part of the sentence is not enough.
    await user.type(input, "Ich bestätige, dass das Kind gelöscht wird");
    expect(deleteButton()).toBeDisabled();
    await user.click(deleteButton());
    expect(deleteChild).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, CHILD_DELETION_CONFIRMATION_PHRASE);
    expect(deleteButton()).toBeEnabled();
    expect(within(dialog()).getByText("Satz stimmt überein.")).toBeVisible();

    await user.click(deleteButton());

    expect(deleteChild).toHaveBeenCalledWith(CHILD_ID, {
      confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`${NAME} wurde entfernt.`),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("accepts the sentence without umlauts, commas and capitals", async () => {
    const { user } = renderDialog(EVERYTHING);
    const typed =
      "ich bestaetige dass das kind geloescht wird und seine stunden danach nicht mehr abgerechnet werden koennen";

    await user.type(within(dialog()).getByLabelText(CONFIRM_LABEL), typed);
    await user.click(deleteButton());

    expect(deleteChild).toHaveBeenCalledWith(CHILD_ID, { confirmation: typed });
  });

  it("asks a child with nothing stored with a simple confirmation, without a sentence", async () => {
    const { user } = renderDialog(NOTHING);

    expect(dialog()).toHaveTextContent(`${NAME} wird gelöscht.`);
    expect(dialog()).toHaveTextContent(
      "Für das Kind sind keine Einträge, Zuweisungen, Stundenplan-Einträge, Krankheitstage, Vertretungen oder Anträge gespeichert.",
    );
    expect(within(dialog()).queryByRole("textbox")).not.toBeInTheDocument();

    await user.click(deleteButton());

    expect(deleteChild).toHaveBeenCalledWith(CHILD_ID, {
      confirmation: undefined,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`${NAME} wurde entfernt.`),
    );
  });

  it("loads the page again when the server found data the dialog did not show yet", async () => {
    deleteChild.mockResolvedValue({
      ok: false,
      error: CHILD_DELETION_CONFIRMATION_MISMATCH,
    });
    const { user, onOpenChange, rerenderWith } = renderDialog(NOTHING);

    await user.click(deleteButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        CHILD_DELETION_CONFIRMATION_MISMATCH,
      ),
    );
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    // The reloaded page brings the new data; the dialog asks for the sentence.
    rerenderWith({ ...NOTHING, sickDays: 1, requiresTypedConfirmation: true });
    expect(within(dialog()).getByLabelText(CONFIRM_LABEL)).toBeVisible();
    expect(deleteButton()).toBeDisabled();
  });

  it("loads the page again when the child is gone, so the dialog says so", async () => {
    deleteChild.mockResolvedValue({ ok: false, error: CHILD_NOT_FOUND });
    const { user, onOpenChange, rerenderWith } = renderDialog(NOTHING);

    await user.click(deleteButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(CHILD_NOT_FOUND),
    );
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    // The reloaded page has no summary for a child that is gone.
    rerenderWith(null);
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(
      "Das Kind wurde nicht gefunden.",
    );
    expect(deleteButton()).toBeDisabled();
  });

  it("shows any other refusal and stays open, without loading the page again", async () => {
    deleteChild.mockResolvedValue({
      ok: false,
      error: "Die Datenbank ist gerade nicht erreichbar.",
    });
    const { user, onOpenChange } = renderDialog(NOTHING);

    await user.click(deleteButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Die Datenbank ist gerade nicht erreichbar.",
      ),
    );
    expect(router.refresh).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("ChildrenTable: opening the delete dialog", () => {
  const mia: SerializedChild = {
    id: CHILD_ID,
    firstName: "Mia",
    lastName: "Beispiel",
    leosOne: false,
    bescheid: null,
    sbIb: null,
    approvedDirectHours: null,
    approvedIndirectHours: null,
    vorviertelstunde: false,
    nachviertelstunde: false,
    ausflugSchullandheim: false,
    schweigepflichtsentbindung: false,
    bemerkung: null,
    school: null,
    costBearer: null,
    pool: null,
    assignments: [],
    schedules: [],
    absences: [],
    vertretungen: [],
    plan: { blocks: [], people: {} },
  };

  function renderTable(deletion: ChildDeletion | null = null) {
    const user = userEvent.setup();
    const props = {
      data: [mia],
      costBearerOptions: [],
      schoolAssistantOptions: [],
      schoolOptions: [],
    };
    const view = render(
      <ChildrenTable
        {...props}
        deletion={deletion}
      />,
    );
    // Renders the page again with new data, as the navigation does.
    function rerenderWith(next: ChildDeletion | null) {
      view.rerender(
        <ChildrenTable
          {...props}
          deletion={next}
        />,
      );
    }
    return { user, rerenderWith };
  }

  it("opens it from the phone's card as from the table's row", async () => {
    const { user } = renderTable();
    const card = screen.getByRole("listitem");
    expect(card).toHaveTextContent("Mia Beispiel");

    await user.click(within(card).getByRole("button", { name: "Aktionen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Löschen" }));

    expect(router.replace).toHaveBeenCalledWith(
      `/admin/children?deleteChild=${CHILD_ID}`,
      { scroll: false },
    );
    expect(dialog()).toHaveTextContent("Mia Beispiel wird gelöscht.");
  });

  it("puts the child in the URL, so the page loads its summary, and shows it once it is there", async () => {
    const { user, rerenderWith } = renderTable();
    const row = screen.getByRole("row", { name: /Mia Beispiel/ });

    await user.click(within(row).getByRole("button", { name: "Aktionen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Löschen" }));

    expect(router.replace).toHaveBeenCalledWith(
      `/admin/children?deleteChild=${CHILD_ID}`,
      { scroll: false },
    );
    expect(dialog()).toHaveTextContent("Mia Beispiel wird gelöscht.");
    expect(
      within(dialog()).getByLabelText("Übersicht wird geladen"),
    ).toBeInTheDocument();

    // The summary of another child (a link opened before) is not this one's.
    rerenderWith({ childId: "child-2", summary: NOTHING });
    expect(
      within(dialog()).getByLabelText("Übersicht wird geladen"),
    ).toBeInTheDocument();

    rerenderWith({ childId: CHILD_ID, summary: EVERYTHING });
    expect(lists()[0]).toContain("2 Zuweisungen");
    expect(within(dialog()).getByLabelText(CONFIRM_LABEL)).toBeVisible();
  });

  it("says so for a link to a child that is gone", () => {
    searchParams.current = new URLSearchParams({ deleteChild: "child-gone" });
    renderTable({ childId: "child-gone", summary: null });

    expect(dialog()).toHaveTextContent("Das Kind wird gelöscht.");
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(
      "Das Kind wurde nicht gefunden.",
    );
    expect(deleteButton()).toBeDisabled();
  });

  it.each([
    ["an empty", "deleteChild="],
    ["a repeated", `deleteChild=${CHILD_ID}&deleteChild=child-2`],
  ])("opens no dialog for %s link", (_what, query) => {
    searchParams.current = new URLSearchParams(query);
    renderTable(null);

    expect(
      screen.queryByRole("dialog", { name: "Kind löschen?" }),
    ).not.toBeInTheDocument();
  });

  it("opens the dialog from a link with the child, and takes the child out of the URL on close", async () => {
    searchParams.current = new URLSearchParams({ deleteChild: CHILD_ID });
    const { user } = renderTable({ childId: CHILD_ID, summary: NOTHING });

    await user.click(
      within(dialog()).getByRole("button", { name: "Abbrechen" }),
    );

    expect(router.replace).toHaveBeenCalledWith("/admin/children", {
      scroll: false,
    });
    expect(
      screen.queryByRole("dialog", { name: "Kind löschen?" }),
    ).not.toBeInTheDocument();
  });
});

// The page reads ?deleteChild= as Next.js gives it (a string, or an array
// when repeated), the table with getAll(); both open a dialog only for one
// non-empty id.
describe("linkedDeleteChildId", () => {
  it.each([
    ["child-1", "child-1"],
    [["child-1"], "child-1"],
    ["", null],
    [[""], null],
    [["child-1", "child-2"], null],
    [[], null],
    [undefined, null],
    [null, null],
  ])("reads %j as %j", (value, expected) => {
    expect(linkedDeleteChildId(value)).toBe(expected);
  });
});
