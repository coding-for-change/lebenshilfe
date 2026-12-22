import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";

// Runs before every component test (the "dom" project in vitest.config.mts),
// after tests/setup.ts. New here, not from a feature PR.
// - jest-dom adds DOM matchers such as toBeInTheDocument().
// - Testing Library unmounts rendered components only on its own when test
//   globals are on; they are off, so clean up after each test.
afterEach(() => {
  cleanup();
});

// Browser APIs that jsdom lacks, as far as our components and the libraries
// they render use them. Checked in tests/setup-dom.test.tsx.
//
// jsdom (31) has its own matchMedia and pointer capture, which are left as
// they are:
// - matchMedia evaluates queries against a 1024×768 viewport, so
//   "(max-width: 767px)" never matches. Setting window.innerWidth does not
//   change that, but useIsMobile() reads window.innerWidth itself. To test a
//   mobile layout, set window.innerWidth (and restore it), or spy on
//   window.matchMedia.
// - Pointer capture knows one mouse, pointerId 1: setPointerCapture() with
//   any other id throws NotFoundError, as a browser does for a pointer that
//   is not down. fireEvent.pointerDown() sends pointerId 0, so pass
//   { pointerId: 1 } to reach a handler that captures the pointer (the
//   children calendar's drag handles); user-event's mouse already uses 1.

// Canvas: jsdom draws only with the optional @napi-rs/canvas package, which is
// not installed; without it getContext() and toDataURL() return null and log
// "Not implemented". With the three stubs below, signature-pad-dialog.tsx
// opens, takes a drawn signature and confirms it with a PNG data URL
// (checked in tests/setup-dom.test.tsx):
// - getContext("2d") returns one context per canvas whose drawing methods are
//   vi.fn() that do nothing. Other context types return null.
// - offsetWidth/offsetHeight: jsdom lays nothing out, so every element is
//   0×0, and the dialog waits for its canvas to have a size before it starts
//   the signature pad. A canvas reports its width and height attributes
//   instead (300×150 unless set), as a canvas without CSS size does in a
//   browser. Other elements stay 0×0. To test a canvas without a size,
//   define offsetWidth on that canvas.
// - toDataURL() returns CANVAS_PNG_DATA_URL, a real 1×1 PNG, whatever was
//   drawn and for any type (a browser falls back to PNG for a type it does
//   not support), or "data:," for a canvas with no pixels, as a browser does.
//   Compare what a component sends with CANVAS_PNG_DATA_URL.
// toBlob() and every other canvas API are not stubbed.

/** What every canvas's toDataURL() returns: a 1×1 PNG of one dark pixel. */
export const CANVAS_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mPg5OT+DwABWQEd7sTmOQAAAABJRU5ErkJggg==";

const DRAWING_METHODS = [
  "arc",
  "beginPath",
  "clearRect",
  "closePath",
  "drawImage",
  "fill",
  "fillRect",
  "lineTo",
  "moveTo",
  "restore",
  "save",
  "scale",
  "setTransform",
  "stroke",
  "translate",
] as const;

const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();

function fakeContext2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context: Record<string, unknown> = {
    canvas,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    globalCompositeOperation: "source-over",
  };
  for (const name of DRAWING_METHODS) context[name] = vi.fn();
  return context as unknown as CanvasRenderingContext2D;
}

HTMLCanvasElement.prototype.getContext = function getContext(
  this: HTMLCanvasElement,
  type: string,
) {
  if (type !== "2d") return null;
  let context = contexts.get(this);
  if (!context) {
    context = fakeContext2d(this);
    contexts.set(this, context);
  }
  return context;
} as typeof HTMLCanvasElement.prototype.getContext;

Object.defineProperties(HTMLCanvasElement.prototype, {
  offsetWidth: {
    configurable: true,
    get(this: HTMLCanvasElement) {
      return this.width;
    },
  },
  offsetHeight: {
    configurable: true,
    get(this: HTMLCanvasElement) {
      return this.height;
    },
  },
});

HTMLCanvasElement.prototype.toDataURL = function toDataURL(
  this: HTMLCanvasElement,
) {
  return this.width === 0 || this.height === 0 ? "data:," : CANVAS_PNG_DATA_URL;
};

// ResizeObserver: jsdom has no layout, so nothing ever changes size. The stub
// observes nothing and never calls back (scroll-hint.tsx, Radix popovers and
// selects, cmdk).
class ResizeObserverStub implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub;

// scrollIntoView: jsdom does not scroll (school-autocomplete.tsx, cmdk).
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

/**
 * Signs on the open SignaturePadDialog as a finger would: waits until the
 * dialog has started its signature pad, then draws one stroke on the canvas.
 * The dialog's "Bestätigen" button is enabled afterwards, and confirming sends
 * CANVAS_PNG_DATA_URL. With several canvases on the page, it signs on the one
 * opened last.
 */
export async function drawSignature(): Promise<void> {
  let canvas: HTMLCanvasElement | undefined;
  // The dialog starts the pad on an animation frame once the canvas has a
  // size, and scales the context to the device pixel ratio (1 in jsdom).
  await waitFor(() => {
    canvas = Array.from(document.querySelectorAll("canvas")).at(-1);
    expect(canvas?.getContext("2d")?.scale).toHaveBeenCalledWith(1, 1);
  });
  const pen = { pointerId: 1, buttons: 1 };
  fireEvent.pointerDown(canvas!, { ...pen, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(canvas!, { ...pen, clientX: 80, clientY: 50 });
  fireEvent.pointerMove(canvas!, { ...pen, clientX: 140, clientY: 30 });
  fireEvent.pointerUp(canvas!, { pointerId: 1, buttons: 0 });
}
