import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import type { ChildOption, QueueRow } from "../schemas";

// The admin's lists of Vertretung and indirect-service requests on the
// Handlungsbedarf page (decided 2026-12-23): open requests, requests whose
// typed name was matched to a child on submission, and entries saved on a
// child whose name another child has too ("Gleicher Name"), in one list by
// date. Each matched child, and each child in the picker, shows what tells
// it apart from a child of the same name (#400). Every name is made up.

type Resolve = (
  id: string,
  input: { childId: string },
) => Promise<ActionResult<void>>;
type Decline = (id: string) => Promise<ActionResult<void>>;
type Check = (input: {
  ids?: string[];
  sharedNameIds?: string[];
}) => Promise<ActionResult<{ checked: number }>>;
const actions = vi.hoisted(() => ({
  resolveVertretungRequestAction: vi.fn<Resolve>(),
  resolveIndirectRequestAction: vi.fn<Resolve>(),
  rejectVertretungRequestAction: vi.fn<Decline>(),
  rejectIndirectRequestAction: vi.fn<Decline>(),
  reassignMatchedRequestAction: vi.fn<Resolve>(),
  rejectMatchedRequestAction: vi.fn<Decline>(),
  markRequestsCheckedAction: vi.fn<Check>(),
}));
vi.mock("../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { RequestQueue } from "./request-queue";

// Two children called Lena Schmidt at different schools, and Tom with
// nothing but his name. Anna Adler is assigned to the first Lena on two
// weekdays.
const lenaAmPark: ChildOption = {
  id: "child-lena-park",
  firstName: "Lena",
  lastName: "Schmidt",
  schoolName: "Schule am Park",
  kostentraegerName: "Bezirk Nord",
  poolName: "Pool Park",
  assistantNames: ["Ben Kurz", "Anna Adler", "Anna Adler"],
};
const lenaAmSee: ChildOption = {
  id: "child-lena-see",
  firstName: "Lena",
  lastName: "Schmidt",
  schoolName: "Schule am See",
  kostentraegerName: "Bezirk Süd",
  poolName: null,
  assistantNames: ["Cem Demir"],
};
const tom: ChildOption = {
  id: "child-tom",
  firstName: "Tom",
  lastName: "Weber",
  schoolName: null,
  kostentraegerName: null,
  poolName: null,
  assistantNames: [],
};
const childOptions = [lenaAmPark, lenaAmSee, tom];

function open(
  id: string,
  childNameText: string,
  matchingChildCount = 0,
): QueueRow {
  return {
    id,
    state: "open",
    date: "2026-11-02",
    startTime: "08:00",
    endTime: "12:00",
    substituteUserName: "Sara Vogel",
    childNameText,
    matchingChildCount,
    note: null,
    child: null,
  };
}

const match: QueueRow = {
  id: "request-match",
  state: "match",
  date: "2026-11-03",
  startTime: "09:00",
  endTime: "13:00",
  substituteUserName: "Sam Muster",
  childNameText: "Lena Schmidt",
  matchingChildCount: null,
  note: null,
  child: lenaAmSee,
};

const sharedName: QueueRow = {
  id: "note-1",
  state: "sharedName",
  date: "2026-11-04",
  startTime: "10:00",
  endTime: "11:00",
  substituteUserName: "Sam Muster",
  childNameText: null,
  matchingChildCount: null,
  note: null,
  child: lenaAmPark,
};

const kinds = [
  {
    kind: "VERTRETUNG" as const,
    resolve: actions.resolveVertretungRequestAction,
    reject: actions.rejectVertretungRequestAction,
    empty: "Keine offenen Vertretungs-Anträge.",
  },
  {
    kind: "INDIRECT" as const,
    resolve: actions.resolveIndirectRequestAction,
    reject: actions.rejectIndirectRequestAction,
    empty: "Keine offenen indirekten Leistungen.",
  },
];

function rows() {
  return screen.getAllByRole("listitem").filter((li) => li.closest("ul"));
}

describe.each(kinds)(
  "the list of $kind requests",
  ({ kind, resolve, reject, empty }) => {
    beforeEach(() => {
      vi.clearAllMocks();
      for (const action of Object.values(actions)) {
        action.mockResolvedValue({ ok: true, data: undefined } as never);
      }
    });

    it("says when nothing waits", () => {
      render(
        <RequestQueue
          kind={kind}
          rows={[]}
          childOptions={[]}
        />,
      );

      expect(screen.getByText(empty)).toBeVisible();
      expect(screen.queryByRole("button")).toBeNull();
    });

    it("shows open requests, matches and notes in one list, each with the day, the Schulbegleiter and what it is", () => {
      render(
        <RequestQueue
          kind={kind}
          rows={[open("open-1", "Mila Unbekannt"), match, sharedName]}
          childOptions={childOptions}
        />,
      );

      const [first, second, third] = screen
        .getAllByRole("listitem")
        .filter((li) => li.parentElement?.tagName === "UL");
      expect(first).toHaveTextContent(
        "02.11.2026, 08:00–12:00· Sara VogelOffenEingegebener Name: „Mila Unbekannt“",
      );
      expect(second).toHaveTextContent(
        "03.11.2026, 09:00–13:00· Sam MusterZugeordnetEingegebener Name: „Lena Schmidt“Zugeordnet: Lena Schmidt · Schule am See · Kostenträger: Bezirk Süd · Schulbegleitung: Cem Demir",
      );
      expect(third).toHaveTextContent(
        "04.11.2026, 10:00–11:00· Sam MusterGleicher NameGespeichert bei: Lena Schmidt · Schule am Park · Kostenträger: Bezirk Nord · Pool: Pool Park · Schulbegleitung: Anna Adler, Ben Kurz",
      );
      // What each can do.
      const buttons = (row: HTMLElement) =>
        within(row)
          .getAllByRole("button")
          .map((b) => b.textContent?.trim());
      expect(within(first).getByRole("combobox")).toHaveTextContent(
        "Kind wählen…",
      );
      expect(buttons(first)).toEqual(["Zuordnen", "Ablehnen"]);
      expect(buttons(second)).toEqual([
        "Bestätigen",
        "Anderes Kind",
        "Ablehnen",
      ]);
      expect(buttons(third)).toEqual(["Bestätigen"]);
    });

    it("hints at a typed name that matches several children, not at one that matches one or none", () => {
      render(
        <RequestQueue
          kind={kind}
          rows={[
            open("shared", "Lena Schmidt", 2),
            open("one", "Tom Weber", 1),
            open("none", "Lena S.", 0),
          ]}
          childOptions={childOptions}
        />,
      );

      expect(rows().map((row) => row.textContent)).toEqual([
        expect.stringContaining("„Lena Schmidt“Name passt auf 2 Kinder."),
        expect.not.stringContaining("Name passt auf"),
        expect.not.stringContaining("Name passt auf"),
      ]);
    });

    it("shows what tells each child apart in the picker, and assigns the one picked to an open request", async () => {
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[open("shared", "Lena Schmidt", 2)]}
          childOptions={childOptions}
        />,
      );

      await user.click(screen.getByRole("combobox"));
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual([
        "Lena SchmidtSchule am Park · Kostenträger: Bezirk Nord · Pool: Pool Park · Schulbegleitung: Anna Adler, Ben Kurz",
        "Lena SchmidtSchule am See · Kostenträger: Bezirk Süd · Schulbegleitung: Cem Demir",
        "Tom Weber",
      ]);

      // The search looks at the name only.
      const search = screen.getByPlaceholderText(/Vor- oder Nachname/);
      await user.type(search, "see");
      expect(screen.queryAllByRole("option")).toEqual([]);
      await user.clear(search);
      await user.type(search, "schmidt");
      const options = screen.getAllByRole("option");
      expect(options).toHaveLength(2);

      await user.click(within(options[1]).getByText(/Schule am See/));
      expect(screen.getByRole("combobox")).toHaveTextContent(
        "Lena Schmidt · Schule am See · Kostenträger: Bezirk Süd · Schulbegleitung: Cem Demir",
      );
      await user.click(
        screen.getByRole("button", {
          name: "Zuordnen: „Lena Schmidt“, 02.11.2026",
        }),
      );

      await waitFor(() =>
        expect(resolve).toHaveBeenCalledWith("shared", {
          childId: lenaAmSee.id,
        }),
      );
      expect(toast.success).toHaveBeenCalledWith("Zuordnung gespeichert.");
    });

    it("declines an open request", async () => {
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[open("open-1", "Mila Unbekannt")]}
          childOptions={childOptions}
        />,
      );

      await user.click(
        screen.getByRole("button", {
          name: "Ablehnen: „Mila Unbekannt“, 02.11.2026",
        }),
      );

      await waitFor(() => expect(reject).toHaveBeenCalledWith("open-1"));
      expect(actions.rejectMatchedRequestAction).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith("Antrag abgelehnt.");
    });

    it("confirms a match", async () => {
      actions.markRequestsCheckedAction.mockResolvedValue({
        ok: true,
        data: { checked: 1 },
      });
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[match]}
          childOptions={childOptions}
        />,
      );

      await user.click(
        screen.getByRole("button", {
          name: "Bestätigen: „Lena Schmidt“, 03.11.2026",
        }),
      );

      expect(actions.markRequestsCheckedAction).toHaveBeenCalledWith({
        ids: ["request-match"],
      });
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("Zuordnung bestätigt."),
      );
    });

    it("chooses another child for a match, from every child but the matched one", async () => {
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[match]}
          childOptions={childOptions}
        />,
      );
      expect(screen.queryByRole("combobox")).toBeNull();

      await user.click(
        screen.getByRole("button", {
          name: "Anderes Kind: „Lena Schmidt“, 03.11.2026",
        }),
      );
      await user.click(screen.getByRole("combobox"));
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual([expect.stringContaining("Schule am Park"), "Tom Weber"]);
      await user.click(screen.getByText("Tom Weber"));
      await user.click(
        screen.getByRole("button", {
          name: "Zuordnen: „Lena Schmidt“, 03.11.2026",
        }),
      );

      await waitFor(() =>
        expect(actions.reassignMatchedRequestAction).toHaveBeenCalledWith(
          "request-match",
          { childId: tom.id },
        ),
      );
      expect(resolve).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith("Anderes Kind zugeordnet.");
    });

    it("declines a match", async () => {
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[match]}
          childOptions={childOptions}
        />,
      );

      await user.click(
        screen.getByRole("button", {
          name: "Ablehnen: „Lena Schmidt“, 03.11.2026",
        }),
      );

      await waitFor(() =>
        expect(actions.rejectMatchedRequestAction).toHaveBeenCalledWith(
          "request-match",
        ),
      );
      expect(reject).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith("Antrag abgelehnt.");
    });

    it("confirms a shared-name note", async () => {
      actions.markRequestsCheckedAction.mockResolvedValue({
        ok: true,
        data: { checked: 1 },
      });
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[sharedName]}
          childOptions={childOptions}
        />,
      );

      await user.click(
        screen.getByRole("button", {
          name: "Bestätigen: Lena Schmidt, 04.11.2026",
        }),
      );

      expect(actions.markRequestsCheckedAction).toHaveBeenCalledWith({
        sharedNameIds: ["note-1"],
      });
    });

    it("confirms every match and note at once, and leaves open requests alone", async () => {
      actions.markRequestsCheckedAction.mockResolvedValue({
        ok: true,
        data: { checked: 2 },
      });
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[open("open-1", "Mila Unbekannt"), match, sharedName]}
          childOptions={childOptions}
        />,
      );

      await user.click(
        screen.getByRole("button", { name: "Alle Zuordnungen bestätigen" }),
      );

      expect(actions.markRequestsCheckedAction).toHaveBeenCalledWith({
        ids: ["request-match"],
        sharedNameIds: ["note-1"],
      });
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("2 Zuordnungen bestätigt."),
      );
    });

    it("offers no button for all of them when only one waits for a confirmation", () => {
      render(
        <RequestQueue
          kind={kind}
          rows={[open("open-1", "Mila Unbekannt"), match]}
          childOptions={childOptions}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Alle Zuordnungen bestätigen" }),
      ).toBeNull();
    });

    it("shows a match whose child was deleted since", () => {
      render(
        <RequestQueue
          kind={kind}
          rows={[{ ...match, child: null }]}
          childOptions={childOptions}
        />,
      );

      expect(screen.getByText(/Zugeordnet:/).parentElement).toHaveTextContent(
        "Zugeordnet: gelöschtes Kind",
      );
    });

    it("shows the server's refusal, and that something went wrong when the call fails", async () => {
      actions.markRequestsCheckedAction.mockResolvedValueOnce({
        ok: false,
        error: "Diese Einträge wurden bereits geprüft oder zurückgezogen.",
      });
      actions.markRequestsCheckedAction.mockRejectedValueOnce(
        new Error("offline"),
      );
      const user = userEvent.setup();
      render(
        <RequestQueue
          kind={kind}
          rows={[match]}
          childOptions={childOptions}
        />,
      );
      const confirm = screen.getByRole("button", { name: /^Bestätigen/ });

      await user.click(confirm);
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "Diese Einträge wurden bereits geprüft oder zurückgezogen.",
        ),
      );
      await user.click(confirm);
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
      expect(toast.success).not.toHaveBeenCalled();
    });
  },
);

it("shows the note of indirect service", () => {
  render(
    <RequestQueue
      kind="INDIRECT"
      rows={[{ ...open("open-1", "Mila Unbekannt"), note: "Elterngespräch" }]}
      childOptions={childOptions}
    />,
  );

  expect(screen.getByText("Notiz: Elterngespräch")).toBeVisible();
});
