import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BADGES, Badge, CalendarLegend, EntryList } from "./plan-boxes";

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

// The marks (decided by the developer 2026-12-24): solid circles with a
// white glyph, never red; the legend shows the same marks, larger text in
// the text colour, each item kept together with its mark.
describe("the marks and the legend", () => {
  it("draws every mark as a solid, non-red circle with a white glyph", () => {
    for (const kind of Object.keys(BADGES) as (keyof typeof BADGES)[]) {
      const { container, unmount } = render(<Badge kind={kind} />);
      const badge = container.querySelector("[data-badge]")!;
      expect(badge).toHaveClass("rounded-full", "text-white", "size-4");
      expect(badge.className).toMatch(
        /bg-(violet|sky|orange|stone|pink|emerald)-[67]00/,
      );
      expect(badge.className).not.toMatch(/red/);
      expect(badge).toHaveAttribute("title", BADGES[kind].label);
      expect(badge).toHaveAttribute("aria-hidden", "true");
      unmount();
    }
    render(
      <Badge
        kind="minus"
        labelled
        title="Ohne Eintrag 10:00–11:00"
      />,
    );
    expect(
      screen.getByRole("img", { name: "Ohne Eintrag 10:00–11:00" }),
    ).toHaveTextContent("−");
  });

  it("explains each mark in the legend, readable and in one piece", () => {
    const { container } = render(<CalendarLegend />);
    const legend = container.firstElementChild!;
    expect(legend).toHaveClass("text-sm", "text-foreground");
    for (const title of ["Plan:", "Abweichung:", "Tag:"]) {
      expect(screen.getByText(title)).toHaveClass("font-semibold");
    }
    const items = [...container.querySelectorAll("[data-legend-item]")];
    const item = (label: string) =>
      items.find((i) => i.textContent?.endsWith(label))!;
    expect(
      item("Minusstunden").querySelector("[data-badge]"),
    ).toHaveTextContent("−");
    expect(item("Überstunden").querySelector("[data-badge]")).toHaveTextContent(
      "+",
    );
    expect(
      item("ohne Zuweisung").querySelector("[data-badge]"),
    ).toHaveAttribute("data-badge", "unassigned");
    for (const label of [
      "Ferien",
      "Kind krank",
      "Schulbegleiter krank",
      "Vertretung",
    ]) {
      expect(item(label).querySelector("[data-badge]")).not.toBeNull();
    }
    expect(
      within(item("Ohne eigenen Eintrag") as HTMLElement).getByRole("img", {
        name: "Ohne eigenen Eintrag",
      }),
    ).toHaveClass("bg-red-600");
    for (const i of items) expect(i).toHaveClass("whitespace-nowrap");
  });
});
