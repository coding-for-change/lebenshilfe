import { useState } from "react";
import { createPortal } from "react-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RecordCard } from "./record-card";

// An action menu that opens a dialog-like input in a portal, the way the
// delete dialog opens from a card's menu on mobile.
function ActionWithPortalInput() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
      >
        Aktionen
      </button>
      {open
        ? createPortal(<input aria-label="Bestätigung" />, document.body)
        : null}
    </>
  );
}

describe("RecordCard", () => {
  it("opens with Enter or Space pressed on the card", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <RecordCard
        title="Testperson Eins"
        onClick={onClick}
      />,
    );

    const card = screen.getByRole("button", { name: /Testperson Eins/ });
    card.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");

    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("ignores other keys on the card", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <RecordCard
        title="Testperson Eins"
        onClick={onClick}
      />,
    );

    screen.getByRole("button", { name: /Testperson Eins/ }).focus();
    await user.keyboard("a");

    expect(onClick).not.toHaveBeenCalled();
  });

  it("keeps spaces typed into a dialog opened from its action menu, without opening the card", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <RecordCard
        title="Testperson Eins"
        onClick={onClick}
        action={<ActionWithPortalInput />}
      />,
    );

    // Tapping the menu does not open the card either.
    await user.click(screen.getByRole("button", { name: "Aktionen" }));
    const input = screen.getByRole("textbox", { name: "Bestätigung" });
    await user.type(input, "Ich bestätige das{Enter}");

    expect(input).toHaveValue("Ich bestätige das");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("is not a button without onClick", () => {
    render(<RecordCard title="Testperson Eins" />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Testperson Eins")).toBeInTheDocument();
  });
});
