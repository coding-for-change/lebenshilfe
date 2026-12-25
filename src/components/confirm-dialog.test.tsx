import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./confirm-dialog";

// After a question closes, focus goes back to the button that asked it, so
// a keyboard or screen-reader user keeps their place. The questions have no
// DialogTrigger, to which Radix would return focus on its own.

function Asking({
  onConfirm = vi.fn(),
  removeOpenerOnConfirm = false,
}: {
  onConfirm?: () => Promise<void> | void;
  removeOpenerOnConfirm?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  return (
    <>
      <button type="button">Davor</button>
      {!gone && (
        <button
          type="button"
          onClick={() => setOpen(true)}
        >
          Eintrag löschen
        </button>
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Eintrag löschen?"
        description="Eintrag von Sam Beispiel am Mo 14.12.2026 löschen?"
        confirmLabel="Löschen"
        variant="destructive"
        onConfirm={async () => {
          await onConfirm();
          if (removeOpenerOnConfirm) setGone(true);
        }}
      />
    </>
  );
}

async function openQuestion(user: ReturnType<typeof userEvent.setup>) {
  const opener = screen.getByRole("button", { name: "Eintrag löschen" });
  await user.click(opener);
  const question = await screen.findByRole("dialog", {
    name: "Eintrag löschen?",
  });
  // Focus is in the question while it is open.
  await waitFor(() =>
    expect(question).toContainElement(document.activeElement as HTMLElement),
  );
  return { opener, question };
}

describe("ConfirmDialog: focus after the question closes", () => {
  it("goes back to the button that asked, after Abbrechen", async () => {
    const user = userEvent.setup();
    render(<Asking />);
    const { opener, question } = await openQuestion(user);

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    await waitFor(() => expect(question).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("goes back to the button that asked, after Escape", async () => {
    const user = userEvent.setup();
    render(<Asking />);
    const { opener, question } = await openQuestion(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("goes back to the button that asked, after the change", async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    render(<Asking onConfirm={onConfirm} />);
    const { opener, question } = await openQuestion(user);

    await user.click(screen.getByRole("button", { name: "Löschen" }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(question).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("leaves focus alone when the button that asked is gone", async () => {
    const user = userEvent.setup();
    render(<Asking removeOpenerOnConfirm />);
    const { opener, question } = await openQuestion(user);

    await user.click(screen.getByRole("button", { name: "Löschen" }));

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(opener).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Davor" })).not.toHaveFocus();
  });
});
