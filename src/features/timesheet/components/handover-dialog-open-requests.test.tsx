import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandoverDialog } from "./handover-dialog";
import { TabMonat } from "./tab-monat";

// The hand-over also waits until the admins have decided every request the
// Schulbegleiter sent for a day of the month (F11): a Vertretung or indirect
// service whose name still has to be matched to a child. The dialog names how
// many are open and keeps the teacher from signing. The server refuses the
// hand-over too (tests/db/handover-open-requests.test.ts).
const submitMonthlyReport = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({
  submitMonthlyReportAction: submitMonthlyReport,
}));
// The hand-over dialog loads the page again with router.refresh() when the
// month changed since it was shown (#524).
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const ONE_OPEN =
  "Für diesen Monat ist noch 1 Antrag offen, den die Verwaltung zuordnen muss. Bitte warten Sie, bis er zugeordnet ist.";
const ONE_CORRECTION =
  "Es gibt noch 1 offene Korrektur in diesem Monat. Bitte prüfen Sie sie zuerst.";

function renderDialog(counts: {
  openRequestCount?: number;
  awaitingConfirmationCount?: number;
}) {
  const onReviewCorrections = vi.fn();
  render(
    <HandoverDialog
      open
      onOpenChange={vi.fn()}
      year={2026}
      month={11}
      events={[]}
      onReviewCorrections={onReviewCorrections}
      {...counts}
    />,
  );
  return { onReviewCorrections };
}

const nextButton = () =>
  screen.getByRole("button", { name: "Weiter zur Unterschrift" });

describe("the hand-over dialog with open requests (F11)", () => {
  it("names one open request and keeps the teacher from signing", async () => {
    const user = userEvent.setup();
    renderDialog({ openRequestCount: 1 });

    expect(screen.getByRole("alert")).toHaveTextContent(ONE_OPEN);
    // Only the admins can decide a request: nothing to confirm here.
    expect(
      screen.queryByRole("button", { name: "Korrekturen prüfen" }),
    ).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Meier");
    expect(nextButton()).toBeDisabled();
    expect(submitMonthlyReport).not.toHaveBeenCalled();
  });

  it("counts several open requests", () => {
    renderDialog({ openRequestCount: 3 });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Für diesen Monat sind noch 3 Anträge offen, die die Verwaltung zuordnen muss. Bitte warten Sie, bis sie zugeordnet sind.",
    );
  });

  it("names open corrections and open requests each in their own line, and leads to the corrections", async () => {
    const user = userEvent.setup();
    const { onReviewCorrections } = renderDialog({
      openRequestCount: 1,
      awaitingConfirmationCount: 1,
    });

    const lines = within(screen.getByRole("alert"))
      .getAllByText(/./, { selector: "p" })
      .map((p) => p.textContent);
    expect(lines).toEqual([ONE_CORRECTION, ONE_OPEN]);
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Meier");
    expect(nextButton()).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: "Korrekturen prüfen" }),
    );
    expect(onReviewCorrections).toHaveBeenCalledOnce();
  });

  describe("opened from the month view", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("counts only the open requests of the month shown", async () => {
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-12-15T12:00:00.000Z"),
      });
      const user = userEvent.setup();
      const november = new Date("2026-11-01T00:00:00.000Z");
      render(
        <TabMonat
          viewDate={november}
          today={new Date("2026-12-15T00:00:00.000Z")}
          selectedDate={november}
          onViewDateChange={() => {}}
          onSelectDay={() => {}}
          events={[]}
          loadedFrom={new Date("2026-06-01T00:00:00.000Z")}
          lockedMonths={new Set()}
          openRequests={[
            { date: "2026-10-31" },
            { date: "2026-11-01" },
            { date: "2026-11-30" },
            { date: "2026-12-01" },
            { date: "2025-11-10" },
          ]}
        />,
      );

      await user.click(
        screen.getByRole("button", { name: "An Lehrkraft übergeben" }),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Freigabe — November 2026",
      });

      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Für diesen Monat sind noch 2 Anträge offen, die die Verwaltung zuordnen muss. Bitte warten Sie, bis sie zugeordnet sind.",
      );
      await user.type(
        within(dialog).getByLabelText("Name Lehrkraft"),
        "Frau Meier",
      );
      expect(
        within(dialog).getByRole("button", { name: "Weiter zur Unterschrift" }),
      ).toBeDisabled();
    });
  });
});
