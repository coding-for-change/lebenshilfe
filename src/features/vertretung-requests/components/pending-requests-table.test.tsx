import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { ChildOption } from "./child-picker";

// The admin's queues on the Handlungsbedarf page (Vertretungs-Anträge,
// Indirekte Leistungen). A typed name that two or more children share goes
// there, as one without a match does (#400): the row says how many children
// the name matches, and the picker shows each child's school and regular
// Schulbegleiter, so children with the same name can be told apart.

type Resolve = (
  id: string,
  input: { childId: string },
) => Promise<ActionResult<void>>;
const resolveVertretung = vi.hoisted(() => vi.fn<Resolve>());
const resolveIndirect = vi.hoisted(() => vi.fn<Resolve>());
vi.mock("../actions", () => ({
  resolveVertretungRequestAction: resolveVertretung,
  rejectVertretungRequestAction: vi.fn(),
  resolveIndirectRequestAction: resolveIndirect,
  rejectIndirectRequestAction: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { PendingRequestsTable } from "./pending-requests-table";
import { PendingIndirectRequestsTable } from "./pending-indirect-requests-table";

// Two children called Lena Schmidt at different schools, and Tom with neither
// a school nor a Schulbegleiter. Anna Adler is assigned to the first Lena on
// two weekdays.
const lenaAmPark: ChildOption = {
  id: "child-lena-park",
  firstName: "Lena",
  lastName: "Schmidt",
  schoolName: "Schule am Park",
  assistantNames: ["Ben Kurz", "Anna Adler", "Anna Adler"],
};
const lenaAmSee: ChildOption = {
  id: "child-lena-see",
  firstName: "Lena",
  lastName: "Schmidt",
  schoolName: "Schule am See",
  assistantNames: ["Cem Demir"],
};
const tom: ChildOption = {
  id: "child-tom",
  firstName: "Tom",
  lastName: "Weber",
  schoolName: null,
  assistantNames: [],
};
const childOptions = [lenaAmPark, lenaAmSee, tom];

function request(id: string, childNameText: string, matchingChildCount = 0) {
  return {
    id,
    childNameText,
    date: "2026-11-02",
    startTime: "08:00",
    endTime: "12:00",
    note: "Elterngespräch",
    substituteUser: { id: "sb-1", name: "Sara Vogel", email: "sara@test" },
    matchingChildCount,
  };
}

const tables = [
  {
    name: "Vertretungs-Anträge",
    Table: PendingRequestsTable,
    resolve: resolveVertretung,
  },
  {
    name: "Indirekte Leistungen",
    Table: PendingIndirectRequestsTable,
    resolve: resolveIndirect,
  },
];

describe.each(tables)("the queue $name", ({ Table, resolve }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolve.mockResolvedValue({ ok: true, data: undefined });
  });

  it("hints at a typed name that matches several children, not at one that matches one or none", () => {
    render(
      <Table
        requests={[
          request("shared", "Lena Schmidt", 2),
          request("one", "Tom Weber", 1),
          request("none", "Lena S.", 0),
        ]}
        childOptions={childOptions}
      />,
    );

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Lena SchmidtName passt auf 2 Kinder."),
      expect.not.stringContaining("Name passt auf"),
      expect.not.stringContaining("Name passt auf"),
    ]);
  });

  it("shows each child's school and regular Schulbegleiter in the picker, and assigns the one picked", async () => {
    const user = userEvent.setup();
    render(
      <Table
        requests={[request("shared", "Lena Schmidt", 2)]}
        childOptions={childOptions}
      />,
    );

    await user.click(screen.getByRole("combobox"));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      "Lena SchmidtSchule am Park · Anna Adler, Ben Kurz",
      "Lena SchmidtSchule am See · Cem Demir",
      "Tom Weber",
    ]);

    // The search looks at the name only.
    await user.type(screen.getByPlaceholderText(/Vor- oder Nachname/), "see");
    expect(screen.queryAllByRole("option")).toEqual([]);
    await user.clear(screen.getByPlaceholderText(/Vor- oder Nachname/));
    await user.type(
      screen.getByPlaceholderText(/Vor- oder Nachname/),
      "schmidt",
    );
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);

    await user.click(within(options[1]).getByText("Schule am See · Cem Demir"));
    expect(screen.getByRole("combobox")).toHaveTextContent(
      "Lena Schmidt · Schule am See · Cem Demir",
    );
    await user.click(screen.getByRole("button", { name: /Zuordnen/ }));

    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith("shared", {
        childId: lenaAmSee.id,
      }),
    );
  });
});
