import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  BADGES,
  Badge,
  CalendarLegend,
  DAY_CHIPS,
  ENTRY_ONLY_FRAME,
  EntryList,
  FILL_CLASSES,
  GREYED_OUT_FRAME,
  PLAN_FRAME,
  TINT_COLUMN,
  TINT_HEADER,
} from "./plan-boxes";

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
        /bg-(cal-(plan|check|standin)|stone-600)/,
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
    // Each group on its own line, however short it is.
    expect(legend).toHaveClass("flex-col");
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
    // A day state seen as the chip in the day head: the chip, with its icon.
    expect(item("Ferien").querySelector(".lucide-tree-palm")).not.toBeNull();
    expect(
      item("Kind krank").querySelector(".lucide-thermometer"),
    ).not.toBeNull();
    // Seen on the blocks: their mark.
    for (const label of ["Schulbegleiter krank", "Vertretung"]) {
      expect(item(label).querySelector("[data-badge]")).not.toBeNull();
    }
    // Someone's time another entry fills is Minusstunden too (decided by
    // the developer 2026-12-24): no red "!" of its own.
    expect(items.map((i) => i.textContent)).not.toContain(
      "Ohne eigenen Eintrag",
    );
    expect(container.querySelector(".bg-red-600")).toBeNull();
    for (const i of items) expect(i).toHaveClass("whitespace-nowrap");
  });

  // Feedback from the developer (2026-12-24): the legend's pink was not the
  // calendar's pink. Each item is a small copy of what the calendar draws,
  // so every colour in it must be one the calendar uses for that meaning.
  it("draws each item only in the colours the calendar uses for it", () => {
    const CALENDAR: Record<string, string[]> = {
      erfasst: [FILL_CLASSES.planEntry, PLAN_FRAME],
      geplant: [FILL_CLASSES.planAssigned, PLAN_FRAME],
      "ohne Zuweisung": [
        FILL_CLASSES.planUnassigned,
        PLAN_FRAME,
        BADGES.unassigned.className,
      ],
      Minusstunden: [
        FILL_CLASSES.planMissing,
        PLAN_FRAME,
        BADGES.minus.className,
      ],
      Überstunden: [
        FILL_CLASSES.entryOnly,
        ENTRY_ONLY_FRAME,
        BADGES.plus.className,
      ],
      "Eintrag trotz Krankmeldung": [BADGES.sickEntry.className],
      Ferien: [
        DAY_CHIPS.holiday.className,
        TINT_HEADER.holiday,
        TINT_COLUMN.holiday,
      ],
      "Kind krank": [
        DAY_CHIPS.childSick.className,
        TINT_HEADER.sick,
        TINT_COLUMN.sick,
      ],
      "Schulbegleiter krank": [
        FILL_CLASSES.greyedOut,
        GREYED_OUT_FRAME,
        BADGES.sbSick.className,
        DAY_CHIPS.sbSick.className,
      ],
      Vertretung: [
        PLAN_FRAME,
        BADGES.vertretung.className,
        DAY_CHIPS.vertretung.className,
      ],
    };
    // A colour class: bg-pink-500/20, border-l-orange-500, dark:text-…,
    // or an arbitrary background such as the stripes of "offen".
    const COLOUR =
      /^(?:dark:)?(?:(?:bg|border(?:-[lrtb])?|text|outline)-(?:[a-z]+-\d{2,3}|cal-[a-z-]+)(?:\/(?:\d+|\[[\d.]+\]))?|bg-\[.+\])$/;
    const colours = (el: Element) =>
      [el, ...el.querySelectorAll("*")].flatMap((e) =>
        (e.getAttribute("class") ?? "")
          .split(/\s+/)
          .filter((c) => COLOUR.test(c)),
      );

    const { container } = render(<CalendarLegend />);
    const items = [...container.querySelectorAll("[data-legend-item]")];
    const labels = items.map((i) =>
      Object.keys(CALENDAR).find((l) => i.textContent!.endsWith(l))!,
    );
    // Every item is accounted for, each once.
    expect([...labels].sort()).toEqual(Object.keys(CALENDAR).sort());

    items.forEach((item, n) => {
      const allowed = new Set(
        CALENDAR[labels[n]].flatMap((c) => c.split(/\s+/)),
      );
      const used = colours(item);
      expect(used.length, labels[n]).toBeGreaterThan(0);
      expect(
        used.filter((c) => !allowed.has(c)),
        `${labels[n]} uses a colour the calendar doesn't`,
      ).toEqual([]);
    });
  });
});
