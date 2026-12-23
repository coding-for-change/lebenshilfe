import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EventBlock } from "./event-block";
import { HOUR_HEIGHT, type CalendarEvent } from "./week-utils";

// A block in the hour grid of the admin week calendar. Stundenplan blocks are
// moved and deleted through the calendar (week-calendar.test.tsx); these are
// the kinds of block that must not be moved: a sick day only offers to be
// deleted, and a Schulbegleiter's own Termin can't be changed here at all.

// jsdom captures only pointer 1, the mouse (tests/setup-dom.ts). A mouse is
// always a primary pointer; jsdom's events are not unless told so, and a
// block's drag starts only for a primary pointer.
const MOUSE = { pointerId: 1, button: 0, isPrimary: true };

function renderBlock(ev: CalendarEvent) {
  const onMove = vi.fn();
  const onDelete = vi.fn();
  render(
    <EventBlock
      ev={ev}
      col={0}
      cols={1}
      onMove={onMove}
      onDelete={onDelete}
    />,
  );
  return { onMove, onDelete, block: screen.getByRole("button") };
}

/** Presses the mouse on the block, drags it an hour down and lets go. */
function dragAnHourDown(block: HTMLElement) {
  fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
  fireEvent.pointerMove(block, { ...MOUSE, clientY: 200 + HOUR_HEIGHT });
  fireEvent.pointerUp(block, MOUSE);
}

describe("EventBlock", () => {
  it("never moves a sick day: a press opens its delete popover", async () => {
    const { block, onMove, onDelete } = renderBlock({
      layer: "absence",
      weekday: 0,
      startHour: 6,
      endHour: 21,
      id: "absence-1",
      label: "Krank",
    });

    dragAnHourDown(block);

    expect(onMove).not.toHaveBeenCalled();
    await userEvent.click(
      await screen.findByRole("button", { name: "Löschen" }),
    );
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("shows a Zuweisung by its name only, with no Tandem badge (#453), and moves it", () => {
    const { block, onMove } = renderBlock({
      layer: "assignment",
      weekday: 0,
      startHour: 8,
      endHour: 12,
      id: "assignment-1",
      label: "Testperson Eins",
    });

    expect(block).toHaveTextContent(/^Testperson Eins$/);
    expect(block.className).not.toContain("ring-1");
    dragAnHourDown(block);

    expect(onMove).toHaveBeenCalledWith(9, 13);
  });

  it("keeps a Schulbegleiter's Termin read-only: no move, no delete", async () => {
    const { block, onMove, onDelete } = renderBlock({
      layer: "event",
      eventKind: "indirect",
      weekday: 0,
      startHour: 9,
      endHour: 10,
      id: "event-1",
      label: "Lehrergespräch",
      sublabel: "09:00–10:00",
    });

    dragAnHourDown(block);
    fireEvent.pointerDown(block, MOUSE);
    fireEvent.pointerUp(block, MOUSE);

    expect(block).toHaveTextContent("Lehrergespräch09:00–10:00");
    expect(onMove).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
  });
});
