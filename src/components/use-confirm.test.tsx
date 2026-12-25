import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useConfirm, type ConfirmQuestion } from "./use-confirm";

// The app's own question in place of the browser's confirm(): the answer is
// awaited where it is asked (a plan change, a delete), and anything but the
// confirm button answers no.

function Asker({
  question,
  onAnswer,
}: {
  question: ConfirmQuestion;
  onAnswer: (yes: boolean) => void;
}) {
  const { ask, dialog } = useConfirm();
  return (
    <>
      {dialog}
      <button
        type="button"
        onClick={async () => onAnswer(await ask(question))}
      >
        Fragen
      </button>
    </>
  );
}

const DELETE: ConfirmQuestion = {
  title: "Eintrag löschen?",
  description: "Erste Zeile\nZweite Zeile",
  confirmLabel: "Löschen",
  variant: "destructive",
};

function renderAsker(question: ConfirmQuestion = DELETE) {
  const onAnswer = vi.fn();
  const user = userEvent.setup();
  render(
    <Asker
      question={question}
      onAnswer={onAnswer}
    />,
  );
  return { user, onAnswer };
}

describe("useConfirm", () => {
  it("answers yes with the confirm button, and closes", async () => {
    const { user, onAnswer } = renderAsker();

    await user.click(screen.getByRole("button", { name: "Fragen" }));
    const question = screen.getByRole("dialog", { name: "Eintrag löschen?" });
    // A text keeps its line breaks.
    expect(within(question).getByText(/Erste Zeile/)).toHaveClass(
      "whitespace-pre-line",
    );
    await user.click(within(question).getByRole("button", { name: "Löschen" }));

    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(true));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("answers no with „Abbrechen“ and with Escape", async () => {
    const { user, onAnswer } = renderAsker();

    await user.click(screen.getByRole("button", { name: "Fragen" }));
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith(false));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Fragen" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(2));
    expect(onAnswer.mock.calls).toEqual([[false], [false]]);
  });

  it("shows a description that is not a text as it is, with its own labels", async () => {
    const { user } = renderAsker({
      title: "Speichern?",
      description: <strong>Wichtig</strong>,
      confirmLabel: "Speichern",
      cancelLabel: "Zurück",
    });

    await user.click(screen.getByRole("button", { name: "Fragen" }));
    const question = screen.getByRole("dialog", { name: "Speichern?" });
    expect(within(question).getByText("Wichtig").tagName).toBe("STRONG");
    expect(
      within(question).getByRole("button", { name: "Zurück" }),
    ).toBeInTheDocument();
    expect(
      within(question).getByRole("button", { name: "Speichern" }),
    ).toBeInTheDocument();
  });

  it("answers an open question no when a new one is asked", async () => {
    const answers: boolean[] = [];
    function Twice() {
      const { ask, dialog } = useConfirm();
      return (
        <>
          {dialog}
          <button
            type="button"
            onClick={() => {
              void ask(DELETE).then((yes) => answers.push(yes));
              void ask({ ...DELETE, title: "Zweite Frage?" }).then((yes) =>
                answers.push(yes),
              );
            }}
          >
            Zweimal fragen
          </button>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Twice />);

    await user.click(screen.getByRole("button", { name: "Zweimal fragen" }));
    const second = await screen.findByRole("dialog", { name: "Zweite Frage?" });
    await user.click(within(second).getByRole("button", { name: "Löschen" }));

    await waitFor(() => expect(answers).toEqual([false, true]));
  });
});
