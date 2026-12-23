import { describe, expect, it } from "vitest";
import { isChildNamed } from "./child-name";

// How a typed name is read, on the server and in the entry form alike.
// Made-up names only.
describe("isChildNamed", () => {
  const lina = { firstName: "Lina", lastName: "Beispielkind" };

  it.each(["Lina Beispielkind", "Beispielkind Lina", "  lina   BEISPIELKIND "])(
    "reads %j as the child's name",
    (typed) => {
      expect(isChildNamed(lina, typed)).toBe(true);
    },
  );

  it.each(["Lina", "Lina B.", "Lina Beispielkinder", ""])(
    "doesn't read %j as the child's name",
    (typed) => {
      expect(isChildNamed(lina, typed)).toBe(false);
    },
  );

  it("reads a double first name with its spaces", () => {
    const anna = { firstName: "Anna  Maria", lastName: "Probe" };

    expect(isChildNamed(anna, "anna maria probe")).toBe(true);
    expect(isChildNamed(anna, "Probe Anna Maria")).toBe(true);
  });
});
