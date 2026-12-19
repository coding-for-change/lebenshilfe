import { describe, expect, it } from "vitest";
import { cn, getInitials } from "./utils";

// The non-date helpers of src/lib/utils.ts. Its date formatters are covered
// with the Berlin-time work (PR #408), which rewrites them.

describe("getInitials", () => {
  it.each([
    ["first and last name", "Anna Schmidt", "AS"],
    ["only the first two of several names", "anna maria schmidt", "AM"],
    ["extra spaces around and between", " Anna  Schmidt ", "AS"],
    ["a single name", "Anna", "A"],
    ["letters beyond A to Z", "Özlem Łukasz", "ÖŁ"],
    ["an empty name", "", ""],
  ])("%s: %j → %j", (_, name, initials) => {
    expect(getInitials(name)).toBe(initials);
  });
});

describe("cn", () => {
  it("joins the classes that apply, and the later of two Tailwind classes for the same property wins", () => {
    const hidden = false;

    expect(
      cn("px-2 py-1 text-sm", hidden && "hidden", undefined, null, {
        "font-bold": true,
        italic: false,
      }),
    ).toBe("px-2 py-1 text-sm font-bold");
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
  });
});
