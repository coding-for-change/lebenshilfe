import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

// Helpers for component tests of a question in the app's own dialog
// (ConfirmDialog in src/components/confirm-dialog.tsx), which the app asks
// instead of the browser's confirm() box.

/** The question with this title, once it is open. */
export function findQuestion(title: string | RegExp): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name: title });
}

/**
 * The text below a question's title, with its line breaks: the dialog's
 * accessible description, read from the element it points to (the
 * accessible description itself would collapse the line breaks).
 */
export function questionText(dialog: HTMLElement): string | null {
  const id = dialog.getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
}

/** Answers the question with the button of this name. */
export async function answer(
  user: Pick<UserEvent, "click">,
  dialog: HTMLElement,
  button: string,
): Promise<void> {
  await user.click(within(dialog).getByRole("button", { name: button }));
}
