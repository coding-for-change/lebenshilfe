import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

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
// not installed; without it getContext() returns null and logs "Not
// implemented". This getContext("2d") returns one context per canvas whose
// drawing methods are vi.fn() that do nothing: enough for
// signature-pad-dialog.tsx and the signature_pad library. Other context types
// return null. toDataURL() is not stubbed.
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
