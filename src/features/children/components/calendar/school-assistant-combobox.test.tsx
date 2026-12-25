import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent, {
  PointerEventsCheckLevel,
} from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";

// The searchable Schulbegleiter list of the calendar's forms, Handlungsbedarf
// and the Historie's new entry. Every caller hears of a choice: a click on a
// name, or Enter on the highlighted one. Closing the list without one calls
// nothing. The Historie's new entry turns on `required`, `disableInvited`
// and `modal` (decided 2026-12-22, DECISIONS.md, "An admin's new entry starts
// with the planned Schulbegleiter").

const ANNA = { id: "profile-anna", name: "Anna Beispiel" };
const BEN = { id: "profile-ben", name: "Ben Muster" };
const PAT = { id: "profile-pat", name: "Pat Neu", invitationOpen: true };
const OPTIONS: SchoolAssistantOption[] = [ANNA, BEN, PAT];

type Extra = { required?: boolean; disableInvited?: boolean; modal?: boolean };

describe("a long name", () => {
  it("is cut short inside the button, and whole in its tooltip", () => {
    const long = {
      id: "profile-long",
      name: "Maximiliane-Sophie Oberndorfer-Schwarzenbach",
    };
    render(
      <SchoolAssistantCombobox
        options={[long]}
        value={long.id}
        onChange={() => {}}
      />,
    );
    const name = screen.getByText(long.name);
    expect(name).toHaveClass("min-w-0", "truncate");
    expect(name).toHaveAttribute("title", long.name);
  });
});

/** The combobox with its own state, starting on `initial`, next to a heading. */
function renderCombobox(initial: string | null, extra: Extra = {}) {
  const onChange = vi.fn<(id: string | null) => void>();
  function Field() {
    const [value, setValue] = useState(initial);
    return (
      <div>
        <h2>Formular</h2>
        <label htmlFor="person">Mitarbeiter</label>
        <SchoolAssistantCombobox
          id="person"
          options={OPTIONS}
          value={value}
          onChange={(id) => {
            onChange(id);
            setValue(id);
          }}
          placeholder="Bitte wählen..."
          {...extra}
        />
      </div>
    );
  }
  const { container } = render(<Field />);
  const user = userEvent.setup({
    // A modal list blocks the pointer on the rest of the page; a click
    // there only closes it.
    pointerEventsCheck: PointerEventsCheckLevel.Never,
  });
  const person = () => screen.getByLabelText("Mitarbeiter");
  async function openList() {
    await user.click(person());
    return screen.findByPlaceholderText("Suchen…");
  }
  // The page around the field: what a modal list hides while it is open.
  return { user, onChange, person, openList, page: container };
}

describe("SchoolAssistantCombobox", () => {
  it("is found by its label and shows the person chosen", () => {
    const { person } = renderCombobox(BEN.id);

    expect(person()).toBe(
      screen.getByRole("combobox", { name: "Mitarbeiter" }),
    );
    expect(person()).toHaveTextContent(BEN.name);
    expect(person()).not.toBeRequired();
  });

  it("reports a click on another name, and closes the list", async () => {
    const { user, onChange, person, openList } = renderCombobox(ANNA.id);

    await openList();
    await user.click(screen.getByRole("option", { name: BEN.name }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith(BEN.id);
    expect(person()).toHaveTextContent(BEN.name);
    expect(screen.queryByRole("option")).toBeNull();
  });

  // As before 2026-12-22, for the calendar's forms and Handlungsbedarf.
  it("clears the field when the person already chosen is clicked again", async () => {
    const { user, onChange, person, openList } = renderCombobox(ANNA.id);

    await openList();
    await user.click(screen.getByRole("option", { name: ANNA.name }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(person()).toHaveTextContent("Bitte wählen...");
  });

  it("opens on the first name, whoever is chosen", async () => {
    const { openList } = renderCombobox(BEN.id);

    await openList();

    expect(
      screen.getByRole("option", { name: ANNA.name, selected: true }),
    ).toBeInTheDocument();
  });

  it("narrows the list to the names that match the search", async () => {
    const { user, onChange, openList } = renderCombobox(null);

    await user.type(await openList(), "mus");

    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([BEN.name]);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith(BEN.id);
  });

  it("says when no name matches", async () => {
    const { user, openList } = renderCombobox(null);

    await user.type(await openList(), "xyz");

    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.getByText("Keine Treffer.")).toBeInTheDocument();
  });

  it("offers a Schulbegleiter whose invitation is open like everyone else", async () => {
    const { user, onChange, openList } = renderCombobox(null);

    await openList();
    const pat = screen.getByRole("option", { name: PAT.name });
    expect(pat).not.toHaveAttribute("aria-disabled", "true");
    await user.click(pat);

    expect(onChange).toHaveBeenCalledExactlyOnceWith(PAT.id);
  });

  it("shows that there is nobody to choose", () => {
    render(
      <SchoolAssistantCombobox
        options={[]}
        value={null}
        onChange={() => {}}
      />,
    );

    expect(screen.getByRole("combobox")).toHaveTextContent(
      "Keine Schulbegleiter.",
    );
    expect(screen.getByRole("combobox")).toBeDisabled();
  });

  describe.each([
    ["a list", {}],
    ["a modal list", { modal: true }],
  ])("closing %s without a choice", (_, extra: Extra) => {
    it("by Escape calls nothing", async () => {
      const { user, onChange, person, openList } = renderCombobox(
        ANNA.id,
        extra,
      );

      await openList();
      await user.keyboard("{Escape}");

      expect(screen.queryByRole("option")).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
      expect(person()).toHaveTextContent(ANNA.name);
    });

    it("by a click outside calls nothing", async () => {
      const { user, onChange, person, openList } = renderCombobox(
        ANNA.id,
        extra,
      );

      await openList();
      await user.click(screen.getByText("Formular"));

      await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
      expect(onChange).not.toHaveBeenCalled();
      expect(person()).toHaveTextContent(ANNA.name);
    });
  });

  describe("required", () => {
    it("tells assistive technology that the field is required", () => {
      const { person } = renderCombobox(null, { required: true });

      expect(person()).toBeRequired();
    });

    it("keeps the person already chosen when they are clicked again, and reports it", async () => {
      const { user, onChange, person, openList } = renderCombobox(ANNA.id, {
        required: true,
      });

      await openList();
      await user.click(screen.getByRole("option", { name: ANNA.name }));

      expect(onChange).toHaveBeenCalledExactlyOnceWith(ANNA.id);
      expect(person()).toHaveTextContent(ANNA.name);
      expect(screen.queryByRole("option")).toBeNull();
    });

    it("opens on the person chosen, and reports Enter on them", async () => {
      const { user, onChange, person, openList } = renderCombobox(BEN.id, {
        required: true,
      });

      await openList();
      expect(
        screen.getByRole("option", { name: BEN.name, selected: true }),
      ).toBeInTheDocument();
      await user.keyboard("{Enter}");

      expect(onChange).toHaveBeenCalledExactlyOnceWith(BEN.id);
      expect(person()).toHaveTextContent(BEN.name);
    });

    it("opens on the first name when nobody is chosen", async () => {
      const { user, onChange, openList } = renderCombobox(null, {
        required: true,
      });

      await openList();
      await user.keyboard("{Enter}");

      expect(onChange).toHaveBeenCalledExactlyOnceWith(ANNA.id);
    });
  });

  describe("disableInvited", () => {
    it("lists a Schulbegleiter whose invitation is open as such, and lets nobody choose them", async () => {
      const { user, onChange, openList } = renderCombobox(null, {
        disableInvited: true,
      });

      await openList();
      const pat = screen.getByRole("option", {
        name: `${PAT.name} (Einladung offen)`,
      });
      expect(pat).toHaveAttribute("aria-disabled", "true");
      expect(
        screen.getByRole("option", { name: BEN.name }),
      ).not.toHaveAttribute("aria-disabled", "true");

      // Neither a click nor the keyboard: down from Anna goes to Ben, and
      // no further, past Pat.
      await user.click(pat);
      expect(onChange).not.toHaveBeenCalled();
      await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
      expect(onChange).toHaveBeenCalledExactlyOnceWith(BEN.id);
    });
  });

  describe("modal", () => {
    it("hides the rest of the page while the list is open, and shows it again", async () => {
      const { user, page, openList } = renderCombobox(null, { modal: true });

      await openList();
      expect(page).toHaveAttribute("aria-hidden", "true");
      await user.keyboard("{Escape}");

      await waitFor(() => expect(page).not.toHaveAttribute("aria-hidden"));
    });

    it("keeps the focus in the open list on Tab", async () => {
      const { user, onChange, openList } = renderCombobox(null, {
        modal: true,
      });

      const search = await openList();
      await user.tab();

      expect(search).toHaveFocus();
      expect(screen.getAllByRole("option")).toHaveLength(OPTIONS.length);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("hides nothing without it", async () => {
      const { page, openList } = renderCombobox(null);

      await openList();

      expect(page).not.toHaveAttribute("aria-hidden");
    });
  });
});
