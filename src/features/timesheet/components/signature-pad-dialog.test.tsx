import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SignaturePadDialog } from "./signature-pad-dialog";

it("gives the drawing surface a test id, since a canvas has no accessible role or name", () => {
  render(
    <SignaturePadDialog
      open
      onOpenChange={vi.fn()}
      title="Einträge bestätigen"
      signerLabel="Unterschrift der Schulbegleitung"
      onConfirm={vi.fn()}
    />,
  );

  expect(screen.getByTestId("signature-canvas").tagName).toBe("CANVAS");
});
