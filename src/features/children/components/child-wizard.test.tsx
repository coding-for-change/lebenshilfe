import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The wizard that creates a child: Stammdaten, Verwaltung, Übersicht. The
// Server Action is a mock.
const createChild = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({ createChildAction: createChild }));
vi.mock("@/features/schools", () => ({ SchoolSelect: () => null }));
vi.mock("@/features/cost-bearers", () => ({ CostBearerCombobox: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ChildWizard } from "./child-wizard";

const NOT_A_NUMBER =
  "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.";

function renderWizard() {
  const onOpenChange = vi.fn();
  render(
    <ChildWizard
      open
      onOpenChange={onOpenChange}
      costBearerOptions={[]}
      onCostBearerCreated={() => {}}
      schoolOptions={[]}
      onSchoolCreated={() => {}}
    />,
  );
  return { onOpenChange };
}

async function toAdministration(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Vorname/), "Lena");
  await user.type(screen.getByLabelText(/Nachname/), "Muster");
  await user.click(screen.getByRole("button", { name: "Weiter" }));
  return screen.getByLabelText(/Genehmigte direkte Leistung/);
}

beforeEach(() => {
  vi.clearAllMocks();
  createChild.mockResolvedValue({
    ok: true,
    data: { child: { id: "child-1" } },
  });
});

describe("ChildWizard: the approved hours", () => {
  // #577: the field was a number field, which hands over an empty value for
  // "--80": the child was created with no hours.
  it("stays on Verwaltung and names the field when the hours can't be read", async () => {
    const user = userEvent.setup();
    renderWizard();
    const hours = await toAdministration(user);

    await user.type(hours, "--80");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(screen.getByText(NOT_A_NUMBER)).toBeInTheDocument();
    expect(hours).toHaveAttribute("aria-invalid", "true");
    expect(hours).toHaveValue("--80");
    expect(createChild).not.toHaveBeenCalled();
  });

  it("creates the child with the hours as typed, with a decimal comma", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderWizard();
    const hours = await toAdministration(user);

    await user.type(hours, "80,5");
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(createChild).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        firstName: "Lena",
        lastName: "Muster",
        approvedDirectHours: 80.5,
        approvedIndirectHours: null,
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
