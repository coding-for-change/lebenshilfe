import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { FIT_NAME, FIT_PART, hideClipped, useHideClipped } from "./fit-content";

type Rect = { left: number; top: number; right: number; bottom: number };

/** jsdom has no layout: give an element the size it would have. */
function place(el: HTMLElement, rect: Rect) {
  el.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    }) as DOMRect;
}

function box(width: number, height: number) {
  const el = document.createElement("div");
  place(el, { left: 0, top: 0, right: width, bottom: height });
  // A 1px border, so the inside is 2px smaller.
  for (const [key, value] of Object.entries({
    clientLeft: 1,
    clientTop: 1,
    clientWidth: width - 2,
    clientHeight: height - 2,
  })) {
    Object.defineProperty(el, key, { value, configurable: true });
  }
  return el;
}

function part(parent: HTMLElement, rect: Rect) {
  const el = document.createElement("span");
  el.setAttribute("data-fit", "");
  place(el, rect);
  parent.appendChild(el);
  return el;
}

describe("hideClipped", () => {
  it("hides the parts that reach past the box's right or bottom edge", () => {
    const b = box(80, 40);
    const time = part(b, { left: 5, top: 5, right: 90, bottom: 18 });
    const alert = part(b, { left: 60, top: 5, right: 76, bottom: 21 });
    const name = part(b, { left: 5, top: 22, right: 70, bottom: 36 });
    const school = part(b, { left: 5, top: 36, right: 50, bottom: 48 });

    hideClipped(b);

    expect(time.style.display).toBe("none");
    expect(alert.style.display).toBe("");
    expect(name.style.display).toBe("");
    expect(school.style.display).toBe("none");
  });

  it("shows a part again once the box is big enough", () => {
    const small = box(40, 20);
    const time = part(small, { left: 5, top: 5, right: 70, bottom: 18 });
    hideClipped(small);
    expect(time.style.display).toBe("none");

    place(small, { left: 0, top: 0, right: 100, bottom: 20 });
    Object.defineProperty(small, "clientWidth", {
      value: 98,
      configurable: true,
    });
    hideClipped(small);
    expect(time.style.display).toBe("");
  });

  it("hides a part whose text runs over it, though the part itself fits", () => {
    const b = box(80, 60);
    const name = part(b, { left: 5, top: 5, right: 75, bottom: 18 });
    Object.defineProperty(name, "clientWidth", { value: 70 });
    Object.defineProperty(name, "scrollWidth", { value: 96 });
    const kind = part(b, { left: 5, top: 20, right: 75, bottom: 32 });
    Object.defineProperty(kind, "clientWidth", { value: 70 });
    Object.defineProperty(kind, "scrollWidth", { value: 70 });

    hideClipped(b);

    expect(name.style.display).toBe("none");
    expect(kind.style.display).toBe("");
  });

  it("keeps a name that is cut short, while its first letters fit", () => {
    const b = box(80, 60);
    const name = (clientWidth: number, top: number) => {
      const el = part(b, { left: 5, top, right: 5 + clientWidth, bottom: top });
      el.setAttribute("data-fit", FIT_NAME["data-fit"]);
      Object.defineProperty(el, "clientWidth", { value: clientWidth });
      Object.defineProperty(el, "scrollWidth", { value: 200 });
      return el;
    };
    const shortened = name(40, 10);
    const tooNarrow = name(12, 20);
    const below = name(40, 90);

    hideClipped(b);

    expect(shortened.style.display).toBe("");
    expect(tooNarrow.style.display).toBe("none");
    expect(below.style.display).toBe("none");
  });

  it("leaves the box's other content alone", () => {
    const b = box(20, 20);
    const other = document.createElement("span");
    place(other, { left: 0, top: 0, right: 200, bottom: 200 });
    b.appendChild(other);

    hideClipped(b);

    expect(other.style.display).toBe("");
  });
});

function Box() {
  const ref = useHideClipped<HTMLDivElement>();
  return (
    <div ref={ref}>
      <span {...FIT_PART}>08:00–12:00</span>
    </div>
  );
}

describe("useHideClipped", () => {
  it("keeps everything when there is no layout to measure", () => {
    render(<Box />);
    expect(screen.getByText("08:00–12:00")).toBeVisible();
  });
});
