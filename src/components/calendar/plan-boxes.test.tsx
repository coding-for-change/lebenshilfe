import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EntryList } from "./plan-boxes";

// The entries of a day in both calendars ("Zuweisung bearbeiten",
// "Vertretung bearbeiten", a block's details): each says whether it carries
// the Schulbegleiter's signature, in those words (decided by the developer
// 2026-12-24; was "Bestätigt" and "Bestätigung durch SB ausstehend").

const entry = (id: string, signed: boolean) => ({
  id,
  start: "08:00",
  end: "10:00",
  userName: "Lea Hoffmann",
  signed,
  note: null,
});

describe("EntryList", () => {
  it("says whether each entry is signed by the Schulbegleiter", () => {
    render(<EntryList entries={[entry("a", true), entry("b", false)]} />);

    const [signed, unsigned] = screen.getAllByRole("listitem");
    expect(signed).toHaveTextContent("Unterschrieben");
    expect(signed).not.toHaveTextContent("ausstehend");
    expect(unsigned).toHaveTextContent("Unterschrift ausstehend");
    expect(screen.queryByText(/Bestätig/)).toBeNull();
    expect(screen.queryByText(/\bSB\b/)).toBeNull();
  });

  it("offers „Löschen“ for each entry only where the list may delete", async () => {
    const onDelete = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<EntryList entries={[entry("a", true)]} />);
    expect(screen.queryByRole("button")).toBeNull();

    rerender(
      <EntryList
        entries={[entry("a", true)]}
        onDelete={onDelete}
      />,
    );
    await user.click(
      within(screen.getByRole("listitem")).getByRole("button", {
        name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen",
      }),
    );
    expect(onDelete).toHaveBeenCalledWith(entry("a", true));
  });
});
