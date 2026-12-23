import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MapSchool } from "../types";
import { MapHoverCard } from "./map-hover-card";

// The card the admin map shows for a school: the children of the day, each
// with the names of their Schulbegleiter. The Tandem label is gone (#453): two
// Schulbegleiter with one child are listed by name, like one.

function school(children: MapSchool["children"]): MapSchool {
  return {
    key: "school:1",
    name: "Schule am Park",
    address: "Musterweg 1, 12345 Musterstadt",
    lat: 53.55,
    lng: 10.01,
    children,
  };
}

describe("MapHoverCard", () => {
  it("lists each child with the names of their Schulbegleiter, and no Tandem label", () => {
    render(
      <MapHoverCard
        school={school([
          {
            id: "child-1",
            firstName: "Mia",
            lastName: "Beispiel",
            assistants: [
              {
                profileId: "profile-1",
                name: "Testperson Eins",
                startTime: "08:00",
                endTime: "12:00",
              },
              {
                profileId: "profile-2",
                name: "Testperson Zwei",
                startTime: "08:00",
                endTime: "12:00",
              },
            ],
          },
          {
            id: "child-2",
            firstName: "Ben",
            lastName: "Muster",
            assistants: [],
          },
        ])}
      />,
    );

    expect(screen.getByText("Schule am Park")).toBeInTheDocument();
    expect(
      screen.getByText("Musterweg 1, 12345 Musterstadt"),
    ).toBeInTheDocument();
    const mia = screen.getByText("Mia Beispiel").closest("li")!;
    expect(
      within(mia)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Testperson Eins", "Testperson Zwei"]);
    const ben = screen.getByText("Ben Muster").closest("li")!;
    expect(ben).toHaveTextContent("Kein Schulbegleiter zugeordnet");
    expect(screen.queryByText(/Tandem/)).toBeNull();
  });

  it("names a Schulbegleiter with several blocks that day once", () => {
    // A Vertretung copies each Stundenplan block of the day, so its
    // substitute comes with one entry per block (#440); so can a Zuweisung.
    render(
      <MapHoverCard
        school={school([
          {
            id: "child-1",
            firstName: "Mia",
            lastName: "Beispiel",
            assistants: [
              {
                profileId: "profile-1",
                name: "Testperson Eins",
                startTime: "08:00",
                endTime: "10:00",
              },
              {
                profileId: "profile-2",
                name: "Testperson Zwei",
                startTime: "10:00",
                endTime: "11:00",
              },
              {
                profileId: "profile-1",
                name: "Testperson Eins",
                startTime: "11:00",
                endTime: "13:00",
              },
            ],
          },
        ])}
      />,
    );

    const mia = screen.getByText("Mia Beispiel").closest("li")!;
    expect(
      within(mia)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Testperson Eins", "Testperson Zwei"]);
  });

  it("names two different Schulbegleiter with the same name each", () => {
    // Each person once means each profile once: two people may share a name.
    render(
      <MapHoverCard
        school={school([
          {
            id: "child-1",
            firstName: "Mia",
            lastName: "Beispiel",
            assistants: [
              {
                profileId: "profile-1",
                name: "Testperson Eins",
                startTime: "08:00",
                endTime: "10:00",
              },
              {
                profileId: "profile-2",
                name: "Testperson Eins",
                startTime: "10:00",
                endTime: "11:00",
              },
              {
                profileId: "profile-1",
                name: "Testperson Eins",
                startTime: "11:00",
                endTime: "13:00",
              },
            ],
          },
        ])}
      />,
    );

    const mia = screen.getByText("Mia Beispiel").closest("li")!;
    expect(
      within(mia)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Testperson Eins", "Testperson Eins"]);
  });

  it("says when no child is there that day, and names a school without a name", () => {
    render(<MapHoverCard school={{ ...school([]), name: "", address: "" }} />);

    expect(screen.getByText("Schule ohne Namen")).toBeInTheDocument();
    expect(
      screen.getByText("Keine Kinder an diesem Tag aktiv."),
    ).toBeInTheDocument();
  });
});
