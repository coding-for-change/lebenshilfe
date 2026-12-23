import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";

// "Zu prüfen" on the Handlungsbedarf page: requests whose typed name was
// matched to a child on submission. The admin checks them one by one or all
// at once; the Schulbegleiter sees them as assigned from then on (decided
// 2026-12-23). Every name is made up.

type Check = (input: {
  ids: string[];
}) => Promise<ActionResult<{ checked: number }>>;
const markChecked = vi.hoisted(() => vi.fn<Check>());
vi.mock("../actions", () => ({
  markRequestsCheckedAction: markChecked,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { RequestsToCheck, type RequestToCheck } from "./requests-to-check";

const vertretung: RequestToCheck = {
  id: "request-1",
  kind: "VERTRETUNG",
  child: {
    id: "child-1",
    firstName: "Lina",
    lastName: "Beispielkind",
    schoolName: "Grundschule am Hang",
    // One name per Zuweisung: shown once each, sorted.
    assistantNames: ["Tom Probe", "Alex Muster", "Tom Probe"],
  },
  date: "2026-11-02",
  startTime: "08:00",
  endTime: "12:00",
  note: null,
  substituteUserName: "Sam Muster",
};
const indirect: RequestToCheck = {
  id: "request-2",
  kind: "INDIRECT",
  child: null,
  date: "2026-11-03",
  startTime: "13:00",
  endTime: "14:00",
  note: "Elterngespräch",
  substituteUserName: "Kim Beispiel",
};

describe("RequestsToCheck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("says when there is nothing to check", () => {
    render(<RequestsToCheck requests={[]} />);

    expect(screen.getByText("Keine Einträge zu prüfen.")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows each request with the child it was matched to, its school and Schulbegleitung, the day and the times", () => {
    render(<RequestsToCheck requests={[vertretung, indirect]} />);

    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent(
      "Sam Muster · VertretungZugeordnet: Lina Beispielkind · Grundschule am Hang · Alex Muster, Tom Probe02.11.2026, 08:00–12:00",
    );
    expect(second).toHaveTextContent(
      "Kim Beispiel · Indirekte LeistungZugeordnet: gelöschtes Kind03.11.2026, 13:00–14:00Elterngespräch",
    );
  });

  it("checks one request", async () => {
    markChecked.mockResolvedValue({ ok: true, data: { checked: 1 } });
    const user = userEvent.setup();
    render(<RequestsToCheck requests={[vertretung, indirect]} />);

    await user.click(
      within(screen.getAllByRole("listitem")[1]).getByRole("button", {
        name: "Geprüft: gelöschtes Kind, 03.11.2026",
      }),
    );

    expect(markChecked).toHaveBeenCalledWith({ ids: ["request-2"] });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Eintrag als geprüft markiert.",
      ),
    );
  });

  it("checks all of them at once", async () => {
    markChecked.mockResolvedValue({ ok: true, data: { checked: 2 } });
    const user = userEvent.setup();
    render(<RequestsToCheck requests={[vertretung, indirect]} />);

    await user.click(
      screen.getByRole("button", { name: "Alle als geprüft markieren" }),
    );

    expect(markChecked).toHaveBeenCalledWith({
      ids: ["request-1", "request-2"],
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "2 Einträge als geprüft markiert.",
      ),
    );
  });

  it("offers no button for all of them when there is only one", () => {
    render(<RequestsToCheck requests={[vertretung]} />);

    expect(
      screen.queryByRole("button", { name: "Alle als geprüft markieren" }),
    ).toBeNull();
  });

  it("shows the server's refusal", async () => {
    markChecked.mockResolvedValue({
      ok: false,
      error: "Diese Einträge wurden bereits geprüft oder zurückgezogen.",
    });
    const user = userEvent.setup();
    render(<RequestsToCheck requests={[vertretung]} />);

    await user.click(screen.getByRole("button", { name: /^Geprüft/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Diese Einträge wurden bereits geprüft oder zurückgezogen.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says that something went wrong when the request fails", async () => {
    markChecked.mockRejectedValue(new Error("offline"));
    const user = userEvent.setup();
    render(<RequestsToCheck requests={[vertretung]} />);

    await user.click(screen.getByRole("button", { name: /^Geprüft/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });
});
