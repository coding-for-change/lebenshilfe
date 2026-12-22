import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandoverDialog } from "./handover-dialog";
import { TabMonat } from "./tab-monat";
import { describeInEachTimeZone } from "../../../../tests/time-zone";

// The hand-over waits until the Schulbegleiter has confirmed every correction
// of the month (#466): the dialog names how many are open, keeps the teacher
// from signing, and leads to the confirmation. The server refuses the
// hand-over too (tests/db/timesheet.test.ts).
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
  "Es gibt noch 1 offene Korrektur in diesem Monat. Bitte prüfen Sie sie zuerst.";

function renderDialog(awaitingConfirmationCount?: number) {
  const onOpenChange = vi.fn();
  const onReviewCorrections = vi.fn();
  render(
    <HandoverDialog
      open
      onOpenChange={onOpenChange}
      year={2026}
      month={11}
      events={[]}
      awaitingConfirmationCount={awaitingConfirmationCount}
      onReviewCorrections={onReviewCorrections}
    />,
  );
  return { onOpenChange, onReviewCorrections };
}

const nextButton = () =>
  screen.getByRole("button", { name: "Weiter zur Unterschrift" });

describe("the hand-over dialog with open corrections (#466)", () => {
  it("names one open correction, keeps the teacher from signing, and leads to the confirmation", async () => {
    const user = userEvent.setup();
    const { onOpenChange, onReviewCorrections } = renderDialog(1);

    expect(screen.getByRole("alert")).toHaveTextContent(ONE_OPEN);
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Meier");
    expect(nextButton()).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: "Korrekturen prüfen" }),
    );

    expect(onReviewCorrections).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(submitMonthlyReport).not.toHaveBeenCalled();
  });

  it("counts several open corrections", () => {
    renderDialog(3);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Es gibt noch 3 offene Korrekturen in diesem Monat. Bitte prüfen Sie sie zuerst.",
    );
  });

  it.each([
    ["none open", 0],
    ["no count given", undefined],
  ])(
    "with %s, shows no notice and lets the teacher go on to sign",
    async (_, awaitingConfirmationCount) => {
      const user = userEvent.setup();
      renderDialog(awaitingConfirmationCount);

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Korrekturen prüfen" }),
      ).not.toBeInTheDocument();
      await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Meier");
      expect(nextButton()).toBeEnabled();
    },
  );

  describeInEachTimeZone("opened from the month view", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("counts only the open corrections of the month shown, and leads to the confirmation", async () => {
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-12-15T12:00:00.000Z"),
      });
      const user = userEvent.setup();
      const onReviewCorrections = vi.fn();
      const november = new Date("2026-11-01T00:00:00.000Z");
      const day = (iso: string) => ({
        date: new Date(`${iso}T00:00:00.000Z`),
      });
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
          entriesAwaitingConfirmation={[
            day("2026-10-31"),
            day("2026-11-01"),
            day("2026-11-30"),
            day("2026-12-01"),
            day("2025-11-10"),
          ]}
          onReviewCorrections={onReviewCorrections}
        />,
      );

      await user.click(
        screen.getByRole("button", { name: "An Lehrkraft übergeben" }),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Freigabe — November 2026",
      });

      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Es gibt noch 2 offene Korrekturen in diesem Monat. Bitte prüfen Sie sie zuerst.",
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Korrekturen prüfen" }),
      );
      expect(onReviewCorrections).toHaveBeenCalledOnce();
      expect(
        screen.queryByRole("dialog", { name: "Freigabe — November 2026" }),
      ).not.toBeInTheDocument();
    });
  });
});
