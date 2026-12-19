import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../tests/time-zone";
import { SignaturePadDialog } from "./signature-pad-dialog";

function openAt(now: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  render(
    <SignaturePadDialog
      open
      onOpenChange={() => {}}
      title="Eintrag unterschreiben"
      signerLabel="Testperson Eins"
      onConfirm={() => {}}
    />,
  );
}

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

// data-ready says when the signature pad takes strokes: the end-to-end tests
// wait for it before they draw. The pad starts once the canvas has a size
// (tests/setup-dom.ts gives a canvas 300×150).
describe("SignaturePadDialog readiness for strokes (data-ready)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function dialog(open: boolean) {
    return (
      <SignaturePadDialog
        open={open}
        onOpenChange={vi.fn()}
        title="Einträge bestätigen"
        signerLabel="Unterschrift der Schulbegleitung"
        onConfirm={vi.fn()}
      />
    );
  }

  const canvas = () => screen.getByTestId("signature-canvas");

  /** Lets the browser draw `count` frames, so pending rAF callbacks run. */
  async function frames(count: number) {
    for (let i = 0; i < count; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }

  it("marks the canvas ready once the signature pad has started on it", async () => {
    render(dialog(true));

    expect(canvas()).toHaveAttribute("data-ready", "false");
    await waitFor(() => expect(canvas()).toHaveAttribute("data-ready", "true"));
  });

  it("stays not ready while the canvas has no size, as during the open animation", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "offsetWidth", "get").mockReturnValue(
      0,
    );
    render(dialog(true));

    await frames(3);

    expect(canvas()).toHaveAttribute("data-ready", "false");
  });

  it("is not ready when the dialog opens again, until the new pad has started", async () => {
    const { rerender } = render(dialog(true));
    await waitFor(() => expect(canvas()).toHaveAttribute("data-ready", "true"));

    rerender(dialog(false));
    expect(screen.queryByTestId("signature-canvas")).toBeNull();
    rerender(dialog(true));

    expect(canvas()).toHaveAttribute("data-ready", "false");
    await waitFor(() => expect(canvas()).toHaveAttribute("data-ready", "true"));
  });
});

// The date is Berlin's, whatever time zone the device is in. The tests set
// zones far from Berlin, so they don't pass by chance on a machine set to
// German time: 23:30 UTC on 30 November is 00:30 on 1 December in Berlin.
describe.each(NON_BERLIN_TIME_ZONES)(
  "SignaturePadDialog date under the signature line, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows the new day from midnight in Berlin", () => {
      openAt("2026-11-30T23:30:00.000Z");

      expect(screen.getByText("× 01.12.2026")).toBeInTheDocument();
    });

    it("shows the previous day until midnight in Berlin", () => {
      openAt("2026-11-30T22:30:00.000Z");

      expect(screen.getByText("× 30.11.2026")).toBeInTheDocument();
    });
  },
);
