import { fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import SignaturePad from "signature_pad";
import { describe, expect, it } from "vitest";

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
