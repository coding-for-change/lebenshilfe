import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../tests/time-zone";
import {
  CANVAS_PNG_DATA_URL,
  drawSignature,
} from "../../../../tests/setup-dom";
import {
  answer,
  findQuestion,
  questionText,
} from "../../../../tests/confirm-dialog";
import {
  ConfirmChangesDialog,
  type PendingConfirmEvent,
} from "./confirm-changes-dialog";
import { CONFIRMATION_OUTDATED } from "../entries-awaiting-confirmation";

// Entries an admin created, corrected or restored for the Schulbegleiter are
// billed only once the Schulbegleiter has confirmed them with a signature. The
// real signature dialog is used.
const confirmWorkEvents = vi.hoisted(() => vi.fn());
const rejectCorrection = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({
  confirmWorkEventsAction: confirmWorkEvents,
  rejectCorrectionAction: rejectCorrection,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The page's entries are loaded again with router.refresh().
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh, replace: vi.fn() }),
}));

const CORRECTION: PendingConfirmEvent = {
  id: "event-1",
  version: "2026-12-18T09:15:00.123Z",
  date: new Date("2026-11-02T00:00:00.000Z"),
  startTime: "08:00",
  endTime: "13:00",
  note: "Ende korrigiert",
  type: "WORK",
  child: { firstName: "Lina", lastName: "Beispielkind" },
};
// From another month and year than the correction.
const INDIRECT: PendingConfirmEvent = {
  id: "event-2",
  version: "2026-12-17T14:02:30.456Z",
  date: new Date("2027-01-04T00:00:00.000Z"),
  startTime: "14:00",
  endTime: "15:30",
  note: null,
  type: "INDIRECT",
  child: { firstName: "Lina", lastName: "Beispielkind" },
};

function renderDialog(events = [CORRECTION, INDIRECT]) {
  const onLater = vi.fn();
  const onConfirmed = vi.fn();
  render(
    <ConfirmChangesDialog
      open
      onLater={onLater}
      onConfirmed={onConfirmed}
      events={events}
      signerLabel="Testperson Eins (Mitarbeiter)"
    />,
  );
  return { onLater, onConfirmed };
}

const confirmDialog = () =>
  screen.getByRole("dialog", { name: "Änderungen bestätigen" });
const signatureDialog = () =>
  screen.getByRole("dialog", { name: "Änderungen signieren" });

beforeEach(() => {
  vi.clearAllMocks();
  confirmWorkEvents.mockResolvedValue({ ok: true, data: { confirmed: 2 } });
});

describe("ConfirmChangesDialog", () => {
  it("lists each entry to confirm with its child, day, year and times", () => {
    renderDialog();

    expect(confirmDialog()).toHaveAccessibleDescription(
      "2 Einträge wurden von der Verwaltung erstellt, geändert oder wiederhergestellt. Bitte prüfen und signieren Sie sie, um sie zu bestätigen.",
    );
    const [correction, indirect] =
      within(confirmDialog()).getAllByRole("listitem");
    expect(correction).toHaveTextContent(
      "Lina Beispielkind08:00–13:00Montag, 2. November 20265hEnde korrigiert",
    );
    expect(indirect).toHaveTextContent(
      "Lina Beispielkind · indirekte Leistung14:00–15:30Montag, 4. Januar 20271h 30m",
    );
  });

  it("asks to check the times of an entry that ends before it starts, instead of a negative length", () => {
    renderDialog([
      { ...CORRECTION, startTime: "10:00", endTime: "08:30", note: null },
    ]);

    const [correction] = within(confirmDialog()).getAllByRole("listitem");
    expect(correction).toHaveTextContent(
      "Lina Beispielkind10:00–08:30Montag, 2. November 2026Zeiten prüfen",
    );
    expect(correction).not.toHaveTextContent(/-\d+h/);
  });

  // An own sick day an admin entered or changed (decided 2026-12-21): no
  // child and no times, but its day and who changed it.
  it("names a sick day by its day, and says whether the admin entered or changed it", () => {
    renderDialog([
      {
        ...CORRECTION,
        id: "sick-entered",
        type: "SICK",
        date: new Date("2026-11-03T00:00:00.000Z"),
        startTime: null,
        endTime: null,
        note: null,
        child: null,
      },
      {
        ...CORRECTION,
        id: "sick-changed",
        type: "SICK",
        date: new Date("2027-01-05T00:00:00.000Z"),
        startTime: null,
        endTime: null,
        note: "Attest liegt vor",
        child: null,
        isCorrection: true,
      },
    ]);

    const [entered, changed] = within(confirmDialog()).getAllByRole("listitem");
    expect(entered).toHaveTextContent(
      /^Krankheitstag am 3\. November 2026 \(von der Verwaltung eingetragen\)$/,
    );
    expect(
      within(entered).queryByRole("button", { name: "Ablehnen" }),
    ).not.toBeInTheDocument();
    expect(changed).toHaveTextContent(
      /^Krankheitstag am 5\. Januar 2027 \(von der Verwaltung geändert\)Attest liegt vorAblehnen$/,
    );
  });

  it("speaks of one entry in the singular", async () => {
    const user = userEvent.setup();
    renderDialog([CORRECTION]);

    expect(confirmDialog()).toHaveAccessibleDescription(
      "Ein Eintrag wurde von der Verwaltung erstellt, geändert oder wiederhergestellt. Bitte prüfen und signieren Sie ihn, um ihn zu bestätigen.",
    );
    await user.click(screen.getByRole("button", { name: "Signieren" }));
    expect(signatureDialog()).toHaveAccessibleDescription(
      "Mit Ihrer Unterschrift bestätigen Sie einen Eintrag.",
    );
  });

  it("confirms every listed entry with one signature", async () => {
    const user = userEvent.setup();
    const { onConfirmed, onLater } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Signieren" }));
    // The pad says how many entries the signature covers, as the hand-over's
    // pad shows its totals.
    expect(signatureDialog()).toHaveAccessibleDescription(
      "Mit Ihrer Unterschrift bestätigen Sie 2 Einträge.",
    );
    expect(
      within(signatureDialog()).getByText("Testperson Eins (Mitarbeiter)"),
    ).toBeVisible();
    expect(confirmWorkEvents).not.toHaveBeenCalled();

    await drawSignature();
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1));
    expect(confirmWorkEvents).toHaveBeenCalledTimes(1);
    // Each entry with the version shown, so the signature covers only that
    // (#491).
    expect(confirmWorkEvents).toHaveBeenCalledWith({
      entries: [
        { id: "event-1", version: "2026-12-18T09:15:00.123Z" },
        { id: "event-2", version: "2026-12-17T14:02:30.456Z" },
      ],
      signaturePngBase64: CANVAS_PNG_DATA_URL,
    });
    expect(toast.success).toHaveBeenCalledWith("Änderungen bestätigt.");
    expect(onLater).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Änderungen signieren" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the entries unconfirmed with the server's message when confirming is refused", async () => {
    confirmWorkEvents.mockResolvedValue({
      ok: false,
      error: "Eintrag nicht gefunden.",
    });
    const user = userEvent.setup();
    const { onConfirmed } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Signieren" }));
    await drawSignature();

    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Eintrag nicht gefunden."),
    );
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(signatureDialog()).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });

  // #491: an admin changed an entry again while the dialog was open. Nothing
  // is confirmed; the list is loaded again for the Schulbegleiter to check.
  it("loads the entries again when one changed since they were shown", async () => {
    confirmWorkEvents.mockResolvedValue({
      ok: false,
      error: CONFIRMATION_OUTDATED,
    });
    const user = userEvent.setup();
    const { onConfirmed, onLater } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Signieren" }));
    await drawSignature();

    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Die Einträge haben sich inzwischen geändert. Bitte prüfen Sie sie erneut.",
      ),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", { name: "Änderungen signieren" }),
    ).not.toBeInTheDocument();
    expect(confirmDialog()).toBeVisible();
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(onLater).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  // "Ablehnen" asks in the app's own dialog, over this one, never in the
  // browser's box (decided 2026-12-24).
  it("asks before rejecting, over the list, and rejects once confirmed", async () => {
    rejectCorrection.mockResolvedValue({ ok: true, data: undefined });
    const user = userEvent.setup();
    const { onLater } = renderDialog([{ ...CORRECTION, isCorrection: true }]);

    await user.click(
      within(confirmDialog()).getByRole("button", { name: "Ablehnen" }),
    );

    const question = await findQuestion("Korrektur ablehnen?");
    expect(questionText(question)).toBe(
      "Die Änderung der Verwaltung wird verworfen. Ihr ursprünglicher, unterschriebener Eintrag gilt wieder.",
    );
    expect(rejectCorrection).not.toHaveBeenCalled();
    await answer(user, question, "Ablehnen");

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Korrektur abgelehnt. Ihr ursprünglicher Eintrag gilt wieder.",
      ),
    );
    expect(rejectCorrection).toHaveBeenCalledExactlyOnceWith("event-1");
    await waitFor(() => expect(question).not.toBeInTheDocument());
    // The list is the page's to close, once the entry is gone from it.
    expect(onLater).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Abbrechen",
      (user: ReturnType<typeof userEvent.setup>, question: HTMLElement) =>
        answer(user, question, "Abbrechen"),
    ],
    [
      "Escape",
      (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}"),
    ],
  ])("rejects nothing on %s, and leaves the list open", async (_, cancel) => {
    const user = userEvent.setup();
    const { onLater } = renderDialog([{ ...CORRECTION, isCorrection: true }]);

    await user.click(
      within(confirmDialog()).getByRole("button", { name: "Ablehnen" }),
    );
    const question = await findQuestion("Korrektur ablehnen?");
    await cancel(user, question);

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(rejectCorrection).not.toHaveBeenCalled();
    expect(onLater).not.toHaveBeenCalled();
    expect(confirmDialog()).toBeVisible();
  });

  // After any refused "Ablehnen" the list is loaded again, so a correction
  // that can no longer be rejected is gone or shows its current state. The
  // question closes, as the correction may no longer be there.
  it("loads the entries again after a refused rejection and shows the reason", async () => {
    const reason =
      "Die Korrektur kann nicht abgelehnt werden: Die Korrektur wurde bereits zurückgenommen.";
    rejectCorrection.mockResolvedValue({ ok: false, error: reason });
    const user = userEvent.setup();
    renderDialog([{ ...CORRECTION, isCorrection: true }]);

    await user.click(screen.getByRole("button", { name: "Ablehnen" }));
    const question = await findQuestion("Korrektur ablehnen?");
    await answer(user, question, "Ablehnen");

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(rejectCorrection).toHaveBeenCalledWith("event-1");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(confirmDialog()).toBeVisible();
  });

  it("lets the Schulbegleiter put it off without signing", async () => {
    const user = userEvent.setup();
    const { onLater, onConfirmed } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Später" }));

    expect(onLater).toHaveBeenCalledTimes(1);
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(confirmWorkEvents).not.toHaveBeenCalled();
  });
});

// AutoRefresh loads the page's data again every 60 s and on coming back to
// the app, also while the signature pad is open. The signature covers the
// entries as the list showed them when "Signieren" was pressed: an entry an
// admin added or changed meanwhile is not signed with them. The server then
// refuses, as the entries awaiting confirmation are no longer the ones
// shown, and the Schulbegleiter checks the new list and signs again
// (DECISIONS.md, "A refresh never costs typed input").
describe("ConfirmChangesDialog while the page loads its data again", () => {
  function dialog(events: PendingConfirmEvent[]) {
    return (
      <ConfirmChangesDialog
        open
        onLater={vi.fn()}
        onConfirmed={vi.fn()}
        events={events}
        signerLabel="Testperson Eins (Mitarbeiter)"
      />
    );
  }

  /**
   * Opens the signature pad on `shown`, draws, lets the page load `reloaded`
   * and confirms.
   */
  async function signWhileReloaded(
    shown: PendingConfirmEvent[],
    reloaded: PendingConfirmEvent[],
  ) {
    const user = userEvent.setup();
    const view = render(dialog(shown));
    await user.click(screen.getByRole("button", { name: "Signieren" }));
    await drawSignature();
    view.rerender(dialog(reloaded));
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );
    await waitFor(() => expect(confirmWorkEvents).toHaveBeenCalledTimes(1));
    return { user };
  }

  it.each([
    {
      shown: [CORRECTION],
      reloaded: [CORRECTION, INDIRECT],
      subtitle: "Mit Ihrer Unterschrift bestätigen Sie einen Eintrag.",
    },
    {
      shown: [CORRECTION, INDIRECT],
      reloaded: [CORRECTION],
      subtitle: "Mit Ihrer Unterschrift bestätigen Sie 2 Einträge.",
    },
  ])(
    "counts on the pad the entries shown at Signieren ($shown.length), not those the page loaded since ($reloaded.length)",
    async ({ shown, reloaded, subtitle }) => {
      const user = userEvent.setup();
      const view = render(dialog(shown));
      await user.click(screen.getByRole("button", { name: "Signieren" }));
      expect(signatureDialog()).toHaveAccessibleDescription(subtitle);

      view.rerender(dialog(reloaded));

      // The list behind the pad (hidden from assistive technology while the
      // pad is open) shows what the page loaded since.
      const list = screen
        .getByRole("heading", { name: "Änderungen bestätigen", hidden: true })
        .closest<HTMLElement>('[role="dialog"]');
      expect(
        within(list!).getAllByRole("listitem", { hidden: true }),
      ).toHaveLength(reloaded.length);
      expect(signatureDialog()).toHaveAccessibleDescription(subtitle);
    },
  );

  it("signs only the entries shown, not one an admin added while the pad was open", async () => {
    await signWhileReloaded([CORRECTION], [CORRECTION, INDIRECT]);

    expect(confirmWorkEvents).toHaveBeenCalledWith({
      entries: [{ id: "event-1", version: "2026-12-18T09:15:00.123Z" }],
      signaturePngBase64: CANVAS_PNG_DATA_URL,
    });
  });

  it("signs an entry in the version shown, not in the one an admin saved while the pad was open", async () => {
    await signWhileReloaded(
      [CORRECTION],
      [
        {
          ...CORRECTION,
          version: "2026-12-23T10:00:00.000Z",
          endTime: "14:00",
        },
      ],
    );

    expect(confirmWorkEvents).toHaveBeenCalledWith({
      entries: [{ id: "event-1", version: "2026-12-18T09:15:00.123Z" }],
      signaturePngBase64: CANVAS_PNG_DATA_URL,
    });
  });

  it("signs the entries shown when the page loads the same data", async () => {
    await signWhileReloaded(
      [CORRECTION, INDIRECT],
      structuredClone([CORRECTION, INDIRECT]),
    );

    expect(confirmWorkEvents).toHaveBeenCalledWith({
      entries: [
        { id: "event-1", version: "2026-12-18T09:15:00.123Z" },
        { id: "event-2", version: "2026-12-17T14:02:30.456Z" },
      ],
      signaturePngBase64: CANVAS_PNG_DATA_URL,
    });
  });

  it("signs the new list once the refused confirmation sent the Schulbegleiter back to it", async () => {
    confirmWorkEvents.mockResolvedValueOnce({
      ok: false,
      error: CONFIRMATION_OUTDATED,
    });
    const { user } = await signWhileReloaded(
      [CORRECTION],
      [CORRECTION, INDIRECT],
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(within(confirmDialog()).getAllByRole("listitem")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Signieren" }));
    await drawSignature();
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );

    await waitFor(() => expect(confirmWorkEvents).toHaveBeenCalledTimes(2));
    expect(confirmWorkEvents).toHaveBeenLastCalledWith({
      entries: [
        { id: "event-1", version: "2026-12-18T09:15:00.123Z" },
        { id: "event-2", version: "2026-12-17T14:02:30.456Z" },
      ],
      signaturePngBase64: CANVAS_PNG_DATA_URL,
    });
  });
});

// The entry's day is a calendar date (UTC midnight); in Los Angeles it would
// be the Sunday evening before if read in the device's time zone.
describe.each(NON_BERLIN_TIME_ZONES)(
  "ConfirmChangesDialog on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    it("shows the entry's own day and year", () => {
      renderDialog();

      const [correction, indirect] =
        within(confirmDialog()).getAllByRole("listitem");
      expect(correction).toHaveTextContent("Montag, 2. November 2026");
      expect(indirect).toHaveTextContent("Montag, 4. Januar 2027");
    });

    it("shows a sick day's own day and year", () => {
      renderDialog([
        {
          ...CORRECTION,
          type: "SICK",
          date: new Date("2027-01-01T00:00:00.000Z"),
          startTime: null,
          endTime: null,
          child: null,
        },
      ]);

      expect(within(confirmDialog()).getByRole("listitem")).toHaveTextContent(
        "Krankheitstag am 1. Januar 2027",
      );
    });
  },
);
