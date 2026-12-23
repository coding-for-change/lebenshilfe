import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SCHOOL_VALUE } from "../schemas";

// The school search of the school wizard and the school details, with Google
// Places suggestions once the user agreed to Google Maps. Google is a stub
// here: it suggests the made-up schools below whose name contains the text.

vi.mock("@/lib/maps/maps-consent", () => ({
  useMapsConsent: () => ({ consent: true, grant: vi.fn() }),
}));
vi.mock("@/lib/maps/maps-loader", () => ({
  loadMapsLibrary: vi.fn(async () => undefined),
}));

import { SchoolAutocomplete } from "./school-autocomplete";

const SCHOOLS = [
  { placeId: "place-park", name: "Schule am Park", city: "Beispielstadt" },
  { placeId: "place-see", name: "Schule am See", city: "Beispielstadt" },
  { placeId: "place-berg", name: "Bergschule", city: "Musterdorf" },
];

const fetchSuggestions = vi.fn(async ({ input }: { input: string }) => ({
  suggestions: SCHOOLS.filter((s) =>
    s.name.toLowerCase().includes(input.toLowerCase()),
  ).map((s) => ({
    placePrediction: {
      placeId: s.placeId,
      mainText: { text: s.name },
      secondaryText: { text: s.city },
      text: { text: `${s.name}, ${s.city}` },
    },
  })),
}));

class Place {
  displayName = "";
  formattedAddress = "";
  location = { lat: () => 53.5, lng: () => 10 };
  constructor(private readonly options: { id: string }) {}
  async fetchFields() {
    const school = SCHOOLS.find((s) => s.placeId === this.options.id)!;
    this.displayName = school.name;
    this.formattedAddress = `Hauptstraße 1, ${school.city}`;
  }
}

beforeEach(() => {
  vi.stubGlobal("google", {
    maps: {
      places: {
        AutocompleteSessionToken: class {},
        AutocompleteSuggestion: {
          fetchAutocompleteSuggestions: fetchSuggestions,
        },
        Place,
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function renderSearch() {
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(
    <SchoolAutocomplete
      value={EMPTY_SCHOOL_VALUE}
      onChange={onChange}
    />,
  );
  const field = await screen.findByRole("combobox");
  return { user, onChange, field };
}

const options = () => screen.getAllByRole("option");
const highlighted = () =>
  screen
    .queryAllByRole("option")
    .filter((o) => o.getAttribute("aria-selected") === "true");

describe("SchoolAutocomplete", () => {
  it("suggests the schools that match the text typed so far", async () => {
    const { user, field } = await renderSearch();

    await user.type(field, "schule am");
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(options()[0]).toHaveTextContent("Schule am Park");
    expect(options()[1]).toHaveTextContent("Schule am See");

    await user.type(field, " s");
    await waitFor(() => expect(options()).toHaveLength(1));
    expect(options()[0]).toHaveTextContent("Schule am See");
  });

  it("moves the highlight with the arrow keys", async () => {
    const { user, field } = await renderSearch();
    await user.type(field, "schule am");
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(highlighted()).toEqual([]);

    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toEqual([options()[0]]);
    expect(field).toHaveAttribute("aria-activedescendant", options()[0].id);

    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toEqual([options()[1]]);

    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(highlighted()).toEqual([options()[1]]);
  });

  it("starts a new list of suggestions without a highlight, so Enter picks nothing", async () => {
    const { user, field, onChange } = await renderSearch();
    await user.type(field, "schule am");
    await waitFor(() => expect(options()).toHaveLength(2));
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted()).toHaveLength(1);

    await user.type(field, " p");
    await waitFor(() => expect(options()).toHaveLength(1));

    expect(highlighted()).toEqual([]);
    expect(field).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("takes the highlighted school with Enter", async () => {
    const { user, field, onChange } = await renderSearch();
    await user.type(field, "schule am");
    await waitFor(() => expect(options()).toHaveLength(2));

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

    await waitFor(() =>
      expect(onChange).toHaveBeenCalledExactlyOnceWith({
        placeId: "place-see",
        name: "Schule am See",
        address: "Hauptstraße 1, Beispielstadt",
        lat: 53.5,
        lng: 10,
      }),
    );
  });

  it("highlights the school under the mouse", async () => {
    const { user, field } = await renderSearch();
    await user.type(field, "schule am");
    await waitFor(() => expect(options()).toHaveLength(2));

    await user.hover(screen.getByText("Schule am See"));

    expect(highlighted()).toEqual([options()[1]]);
  });
});
