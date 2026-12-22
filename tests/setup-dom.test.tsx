import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import SignaturePad from "signature_pad";
import { describe, expect, it, vi } from "vitest";
import { SignaturePadDialog } from "@/features/timesheet/components/signature-pad-dialog";
import { CANVAS_PNG_DATA_URL } from "./setup-dom";

// The browser APIs tests/setup-dom.ts adds, and the ones jsdom brings itself.

function Probe() {
  const box = useRef<HTMLDivElement>(null);
  const [captured, setCaptured] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(() => {});
    observer.observe(box.current!);
    box.current!.scrollIntoView({ block: "nearest" });
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={box}
      data-testid="box"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setCaptured(true);
      }}
    >
      {captured ? "captured" : "idle"}
    </div>
  );
}

describe("DOM test setup", () => {
  it("gives every canvas one 2D context whose drawing calls do nothing", () => {
    render(<canvas data-testid="pad" />);
    const canvas = screen.getByTestId<HTMLCanvasElement>("pad");

    const context = canvas.getContext("2d")!;
    context.scale(2, 2);

    expect(context.scale).toHaveBeenCalledWith(2, 2);
    expect(context.canvas).toBe(canvas);
    expect(canvas.getContext("2d")).toBe(context);
    expect(canvas.getContext("webgl")).toBeNull();
  });

  it("lets signature_pad start on a canvas", () => {
    render(<canvas data-testid="pad" />);

    const pad = new SignaturePad(screen.getByTestId("pad"));

    expect(pad.isEmpty()).toBe(true);
    pad.off();
  });

  it("gives a canvas the size of its width and height, other elements none", () => {
    render(
      <div data-testid="box">
        <canvas data-testid="default" />
        <canvas
          data-testid="sized"
          width={40}
          height={20}
        />
      </div>,
    );

    const sized = screen.getByTestId<HTMLCanvasElement>("sized");
    expect([sized.offsetWidth, sized.offsetHeight]).toEqual([40, 20]);
    const standard = screen.getByTestId<HTMLCanvasElement>("default");
    expect([standard.offsetWidth, standard.offsetHeight]).toEqual([300, 150]);
    const box = screen.getByTestId("box");
    expect([box.offsetWidth, box.offsetHeight]).toEqual([0, 0]);
  });

  it("turns a canvas into a real PNG data URL, or into data:, without pixels", () => {
    render(<canvas data-testid="pad" />);
    const canvas = screen.getByTestId<HTMLCanvasElement>("pad");

    const url = canvas.toDataURL("image/png");

    expect(url).toBe(CANVAS_PNG_DATA_URL);
    // The server takes a signature of at least 100 characters.
    expect(url.length).toBeGreaterThanOrEqual(100);
    const png = Buffer.from(
      url.replace("data:image/png;base64,", ""),
      "base64",
    );
    // The PNG signature, then the IHDR chunk: 1×1 pixels, 8-bit RGBA.
    expect([...png.subarray(0, 8)]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(png.subarray(12, 16).toString("latin1")).toBe("IHDR");
    expect([
      png.readUInt32BE(16),
      png.readUInt32BE(20),
      png[24],
      png[25],
    ]).toEqual([1, 1, 8, 6]);
    expect(png.subarray(-8, -4).toString("latin1")).toBe("IEND");
    canvas.width = 0;
    expect(canvas.toDataURL()).toBe("data:,");
  });

  it("lets the signature dialog take a drawn signature and confirm it as a PNG", async () => {
    const onConfirm = vi.fn();
    render(
      <SignaturePadDialog
        open
        onOpenChange={vi.fn()}
        title="Einträge bestätigen"
        signerLabel="Unterschrift der Schulbegleitung"
        onConfirm={onConfirm}
      />,
    );
    const canvas = document.querySelector("canvas")!;
    const confirm = screen.getByRole("button", { name: /Bestätigen/ });
    // The dialog starts the pad on an animation frame once the canvas has a
    // size, and scales the context to the device pixel ratio (1 in jsdom).
    await waitFor(() => {
      expect(canvas.getContext("2d")!.scale).toHaveBeenCalledWith(1, 1);
    });
    expect(confirm).toBeDisabled();

    const pen = { pointerId: 1, buttons: 1 };
    fireEvent.pointerDown(canvas, { ...pen, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(canvas, { ...pen, clientX: 80, clientY: 50 });
    fireEvent.pointerMove(canvas, { ...pen, clientX: 140, clientY: 30 });
    fireEvent.pointerUp(canvas, { pointerId: 1, buttons: 0 });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith(CANVAS_PNG_DATA_URL);
    });
  });

  it("has ResizeObserver and scrollIntoView, and jsdom's pointer capture for pointerId 1", () => {
    render(<Probe />);
    const box = screen.getByTestId("box");

    fireEvent.pointerDown(box, { pointerId: 1 });

    expect(box).toHaveTextContent("captured");
    // Any other pointer is not down as far as jsdom knows.
    expect(() => box.setPointerCapture(0)).toThrow(
      expect.objectContaining({ name: "NotFoundError" }),
    );
  });

  it("uses jsdom's matchMedia, with a 1024 px wide viewport", () => {
    expect(window.matchMedia("(min-width: 1024px)").matches).toBe(true);
    expect(window.matchMedia("(max-width: 767px)").matches).toBe(false);
  });
});
