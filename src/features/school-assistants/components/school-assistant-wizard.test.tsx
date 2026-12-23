import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { CreateSchoolAssistantInput } from "../schemas";

// The wizard that creates a Schulbegleiter. The Server Action is a mock that
// answers like the real one.
const createSchoolAssistant = vi.hoisted(() =>
  vi.fn<
    (
      input: CreateSchoolAssistantInput,
    ) => Promise<ActionResult<{ success: boolean }>>
  >(async () => ({ ok: true, data: { success: true } })),
);
vi.mock("../actions", () => ({
  createSchoolAssistantAction: createSchoolAssistant,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const WEEKLY_HOURS_INVALID =
  "Die Stunden pro Woche müssen eine Zahl sein, z. B. 20 oder 12,5.";
const WEEKLY_HOURS_TOO_PRECISE =
  "Die Stunden pro Woche dürfen höchstens zwei Nachkommastellen haben, z. B. 7,25.";

import { SchoolAssistantWizard } from "./school-assistant-wizard";

/** Renders the wizard, fills in the first step and goes on to "Vertrag". */
async function openContractStep() {
  const user = userEvent.setup();
  render(
    <SchoolAssistantWizard
      open
      onOpenChange={() => {}}
      workshops={[]}
    />,
  );
  await user.type(screen.getByLabelText(/^Name/), "Erika Beispiel");
  await user.type(
    screen.getByLabelText(/^E-Mail/),
    "erika.beispiel@example.test",
  );
  await user.click(screen.getByRole("button", { name: "Weiter" }));
  return user;
}

describe("SchoolAssistantWizard: the weekly hours", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // #436: "1.2.3" was read as 1.2 hours. The field only takes digits, commas
  // and points, so this is the junk that can still be typed.
  it.each(["1.2.3", "12,5,0", "12,"])(
    "stays on the step and says why for %j",
    async (typed) => {
      const user = await openContractStep();
      const hours = screen.getByLabelText(/^Stunden/);

      await user.type(hours, typed);
      await user.click(screen.getByRole("button", { name: "Weiter" }));

      expect(screen.getByText(WEEKLY_HOURS_INVALID)).toBeInTheDocument();
      expect(screen.getByLabelText(/^Stunden/)).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    },
  );

  // Comma and point both separate the decimals; a third decimal can't be
  // stored exactly ("7,125" would be saved as 7,13), so it is refused.
  it.each(["7,125", "1.000", "1,000", "12.345"])(
    "stays on the step and asks for at most two decimals for %j",
    async (typed) => {
      const user = await openContractStep();
      const hours = screen.getByLabelText(/^Stunden/);

      await user.type(hours, typed);
      await user.click(screen.getByRole("button", { name: "Weiter" }));

      expect(screen.getByText(WEEKLY_HOURS_TOO_PRECISE)).toBeInTheDocument();
      expect(screen.getByLabelText(/^Stunden/)).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    },
  );

  // More whole hours than the limit are a number: the limit says so.
  it("stays on the step and names the limit for 1000 hours", async () => {
    const user = await openContractStep();

    await user.type(screen.getByLabelText(/^Stunden/), "1000");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(
      screen.getByText("Maximal 168 Stunden pro Woche."),
    ).toBeInTheDocument();
    expect(screen.queryByText(WEEKLY_HOURS_INVALID)).not.toBeInTheDocument();
  });

  it("sends the hours with a decimal comma as a number", async () => {
    const user = await openContractStep();

    await user.type(screen.getByLabelText(/^Stunden/), "12,5");
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await user.click(screen.getByRole("button", { name: "Einladung senden" }));

    expect(createSchoolAssistant).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Erika Beispiel",
        email: "erika.beispiel@example.test",
        weeklyHours: 12.5,
      }),
    );
  });
});

// The page loads its data again while the wizard is open (AutoRefresh, once a
// minute and when the admin comes back to the page): the workshops come as a
// new list. A half-filled wizard keeps what was typed and its step (#538).
describe("SchoolAssistantWizard: the page loads its data again", () => {
  const workshops = () => [
    { id: "workshop-1", name: "Erste Hilfe", description: null },
  ];
  const wizard = (list: ReturnType<typeof workshops>) => (
    <SchoolAssistantWizard
      open
      onOpenChange={() => {}}
      workshops={list}
    />
  );

  it("keeps what was typed and the step", async () => {
    const user = userEvent.setup();
    const view = render(wizard(workshops()));
    await user.type(screen.getByLabelText(/^Name/), "Erika Beispiel");
    await user.type(
      screen.getByLabelText(/^E-Mail/),
      "erika.beispiel@example.test",
    );
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await user.type(screen.getByLabelText(/^Stunden/), "20");

    view.rerender(wizard(workshops()));

    expect(screen.getByLabelText(/^Stunden/)).toHaveValue("20");
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(screen.getByLabelText(/^Name/)).toHaveValue("Erika Beispiel");
    expect(screen.getByLabelText(/^E-Mail/)).toHaveValue(
      "erika.beispiel@example.test",
    );
  });

  // Another admin created a workshop while the wizard was open: it shows up
  // with the new data, and can be ticked and saved like the others.
  it("lets the admin tick a workshop that came with the new data, and sends it", async () => {
    createSchoolAssistant.mockClear();
    const user = userEvent.setup();
    const view = render(wizard(workshops()));
    await user.type(screen.getByLabelText(/^Name/), "Erika Beispiel");
    await user.type(
      screen.getByLabelText(/^E-Mail/),
      "erika.beispiel@example.test",
    );
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    view.rerender(
      wizard([
        ...workshops(),
        { id: "workshop-2", name: "Autismus Basics", description: null },
      ]),
    );
    const added = screen.getByRole("checkbox", { name: /Autismus Basics/ });
    await user.click(added);
    expect(added).toBeChecked();
    fireEvent.change(screen.getByLabelText("Teilnahmedatum"), {
      target: { value: "2026-11-20" },
    });
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await user.click(screen.getByRole("button", { name: "Einladung senden" }));

    expect(createSchoolAssistant).toHaveBeenCalledWith(
      expect.objectContaining({
        workshops: [{ workshopId: "workshop-2", attendedOn: "2026-11-20" }],
      }),
    );
  });
});
