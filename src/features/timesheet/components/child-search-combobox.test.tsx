import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChildSearchCombobox, type ChildOption } from "./child-search-combobox";

// The search offers only what the server returns for the typed text; the
// Server Action limits it to the Schulbegleiter's own children.
const searchAssignedChildren = vi.hoisted(() => vi.fn());
vi.mock("@/features/children/actions", () => ({
  searchAssignedChildrenAction: searchAssignedChildren,
}));

const LINA: ChildOption = {
  id: "lina",
  firstName: "Lina",
  lastName: "Beispielkind",
};
const LEON: ChildOption = { id: "leon", firstName: "Leon", lastName: "Muster" };

/** The combobox with its value kept like a form would keep it. */
function Field({ onChange }: { onChange: (c: ChildOption | null) => void }) {
  const [value, setValue] = useState<ChildOption | null>(null);
  return (
    <ChildSearchCombobox
      value={value}
      onChange={(child) => {
        onChange(child);
        setValue(child);
      }}
    />
  );
}

function renderField() {
  const onChange = vi.fn();
  render(<Field onChange={onChange} />);
  return { onChange, user: userEvent.setup() };
}

const combobox = () => screen.getByRole("combobox");
const searchBox = () =>
  screen.getByPlaceholderText("Vor- oder Nachname tippen…");

beforeEach(() => {
  vi.clearAllMocks();
  searchAssignedChildren.mockResolvedValue({ ok: true, data: [LINA, LEON] });
});

describe("ChildSearchCombobox", () => {
  it("asks for a letter before it searches", async () => {
    const { user } = renderField();

    expect(combobox()).toHaveTextContent("Kind suchen…");
    await user.click(combobox());

    expect(
      await screen.findByText("Mindestens einen Buchstaben tippen."),
    ).toBeVisible();
    expect(searchAssignedChildren).not.toHaveBeenCalled();
  });

  it("searches for the typed text once, and picks a child from the results", async () => {
    const { user, onChange } = renderField();
    await user.click(combobox());

    await user.type(searchBox(), "Le");

    await screen.findByRole("option", { name: "Leon Muster" });
    expect(searchAssignedChildren).toHaveBeenCalledTimes(1);
    expect(searchAssignedChildren).toHaveBeenCalledWith("Le");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Lina Beispielkind",
      "Leon Muster",
    ]);

    await user.click(screen.getByRole("option", { name: "Leon Muster" }));

    expect(onChange).toHaveBeenCalledWith(LEON);
    expect(combobox()).toHaveTextContent("Leon Muster");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
  });

  it("clears the child when the picked child is picked again", async () => {
    const { user, onChange } = renderField();
    await user.click(combobox());
    await user.type(searchBox(), "Lina");
    await user.click(
      await screen.findByRole("option", { name: "Lina Beispielkind" }),
    );

    await user.click(combobox());
    await user.click(
      await screen.findByRole("option", { name: "Lina Beispielkind" }),
    );

    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(combobox()).toHaveTextContent("Kind suchen…");
  });

  it.each([
    ["nothing is found", { ok: true, data: [] }],
    ["the search is refused", { ok: false, error: "Nicht angemeldet." }],
  ])("says that there are no results when %s", async (_, result) => {
    searchAssignedChildren.mockResolvedValue(result);
    const { user, onChange } = renderField();
    await user.click(combobox());

    await user.type(searchBox(), "Xaver");

    expect(await screen.findByText("Keine Treffer.")).toBeVisible();
    await waitFor(() =>
      expect(searchAssignedChildren).toHaveBeenCalledWith("Xaver"),
    );
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
