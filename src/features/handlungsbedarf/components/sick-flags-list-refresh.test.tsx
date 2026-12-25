import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProblemFlag } from "../schemas";

// "Vertretung eintragen" in the Krankheitsfälle of /admin/handlungsbedarf
// while the page loads its data again (AutoRefresh: every 60 s, and on
// coming back to the tab). The page then gets the flags as new objects, and
// a new case may have come in meanwhile. A refresh never changes what an
// action acts on, and never costs the admin's pick: the open popover stays
// with the child it was opened for (DECISIONS.md, "A refresh never costs
// typed input").

const createVertretung = vi.hoisted(() => vi.fn());
const getChildDay = vi.hoisted(() => vi.fn());
vi.mock("@/features/children/actions", () => ({
  createVertretungAction: createVertretung,
  updateVertretungAction: vi.fn(),
  deleteVertretungAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
  getChildDayAction: getChildDay,
  listBusyTimesAction: vi.fn(async () => ({ ok: true, data: [] })),
  listSickSchoolAssistantsAction: vi.fn(async () => ({ ok: true, data: [] })),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { SickFlagsList } from "./sick-flags-list";

const TODAY = "2026-12-21";
const YESTERDAY = "2026-12-18";

type SickFlag = Parameters<typeof SickFlagsList>[0]["flags"][number];

/** A Schulbegleiter off sick on `date`, and nobody covers their child. */
function sickWithoutCover(
  childId: string,
  childName: string,
  date = TODAY,
): SickFlag {
  return {
    kind: "SB_SICK_NO_SUBSTITUTE",
    date,
    childId,
    childName,
    sbUserId: `sb-${childId}`,
    sbName: "Anna Adler",
    sbProfileId: `profile-sb-${childId}`,
    open: null,
  } satisfies ProblemFlag;
}

const BEA = sickWithoutCover("child-bea", "Bea Beispiel");
const MIA = sickWithoutCover("child-mia", "Mia Muster");
const ADA = sickWithoutCover("child-ada", "Ada Anfang");
const OPTIONS = [{ id: "profile-ben", name: "Ben Kurz", poolName: null }];

function list(flags: SickFlag[]) {
  return (
    <SickFlagsList
      flags={flags}
      schoolAssistantOptions={OPTIONS}
      today={TODAY}
    />
  );
}

/** The flags as a refresh delivers them: equal values, new objects. */
const reloaded = (flags: SickFlag[]) => structuredClone(flags);

/** The child's date as the card loads it: Anna Adler there all morning. */
function dayOf(childId: string) {
  const anna = {
    id: `a-${childId}`,
    profileId: `profile-sb-${childId}`,
    userId: `sb-${childId}`,
    userName: "Anna Adler",
    weekday: 0,
    startTime: null,
    endTime: null,
    source: "plan" as const,
  };
  return {
    childId,
    childName: childId,
    blocks: [{ id: "b1", startTime: "08:00", endTime: "12:00" }],
    weeklyBlocks: null,
    hasPlan: true,
    lessons: { day: null, weekly: [{ start: "08:00", end: "12:00" }] },
    assignments: [anna],
    weeklyAssignments: [anna],
    vertretungen: [],
    sickUserIds: [anna.userId],
    absent: false,
    holiday: false,
  };
}

/** The card's field for the substitute. */
const substituteField = () =>
  within(screen.getByRole("dialog")).getByRole("combobox");

/** Opens "Vertretung eintragen" in Mia's row and picks Ben Kurz. */
async function pickForMia(flags: SickFlag[]) {
  const user = userEvent.setup();
  const view = render(list(flags));
  const miaRow = screen
    .getAllByRole("listitem")
    .find((item) => within(item).queryByText("Mia Muster"));
  await user.click(
    within(miaRow!).getByRole("button", { name: /Vertretung eintragen/ }),
  );
  await waitFor(() => expect(substituteField()).toBeInTheDocument());
  await user.click(substituteField());
  await user.click(await screen.findByRole("option", { name: /Ben Kurz/ }));
  expect(substituteField()).toHaveTextContent("Ben Kurz");
  return { user, view };
}

async function save(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Anlegen" }));
  await waitFor(() => expect(createVertretung).toHaveBeenCalledTimes(1));
}

/** What the card books for Mia: all of Anna Adler's time. */
const FOR_MIA = {
  childId: "child-mia",
  date: TODAY,
  replacedProfileId: "profile-sb-child-mia",
  substituteProfileId: "profile-ben",
  startTime: null,
  endTime: null,
};

beforeEach(() => {
  createVertretung.mockReset();
  createVertretung.mockResolvedValue({ ok: true, data: { success: true } });
  getChildDay.mockReset();
  getChildDay.mockImplementation(async (childId: string) => ({
    ok: true,
    data: dayOf(childId),
  }));
});

describe("SickFlagsList: an open Vertretung popover across a refresh", () => {
  it("books the child it was opened for when a new case comes in above it", async () => {
    const { user, view } = await pickForMia([BEA, MIA]);

    // Ada was reported meanwhile and sorts first: Mia's row moves down.
    view.rerender(list([ADA, ...reloaded([BEA, MIA])]));

    expect(substituteField()).toHaveTextContent("Ben Kurz");
    await save(user);
    expect(createVertretung).toHaveBeenCalledWith(FOR_MIA);
  });

  it("names the child and the day it books for, also after a refresh", async () => {
    const { view } = await pickForMia([BEA, MIA]);
    const popover = () => within(screen.getByRole("dialog"));
    expect(
      popover().getByText("Mia Muster, Mo 21.12.2026"),
    ).toBeInTheDocument();

    view.rerender(list([ADA, ...reloaded([BEA, MIA])]));

    expect(
      popover().getByText("Mia Muster, Mo 21.12.2026"),
    ).toBeInTheDocument();
  });

  it("books the child it was opened for when a case above it is gone", async () => {
    const { user, view } = await pickForMia([ADA, BEA, MIA]);

    // Ada's case was solved elsewhere: Mia's row moves up.
    view.rerender(list(reloaded([BEA, MIA])));

    await save(user);
    expect(createVertretung).toHaveBeenCalledWith(FOR_MIA);
  });

  it("keeps the popover and the pick when the first case of an earlier day comes in", async () => {
    const { user, view } = await pickForMia([BEA, MIA]);

    // A sick day of yesterday, reported late: the list now has two groups.
    view.rerender(
      list([
        ...reloaded([BEA, MIA]),
        sickWithoutCover("child-ole", "Ole Olsen", YESTERDAY),
      ]),
    );

    expect(screen.getByText("Vergangene Tage (1)")).toBeInTheDocument();
    expect(substituteField()).toHaveTextContent("Ben Kurz");
    await save(user);
    expect(createVertretung).toHaveBeenCalledWith(FOR_MIA);
  });

  it("keeps the popover and the pick when the data is the same", async () => {
    const { user, view } = await pickForMia([BEA, MIA]);

    view.rerender(list(reloaded([BEA, MIA])));

    expect(substituteField()).toHaveTextContent("Ben Kurz");
    await save(user);
    expect(createVertretung).toHaveBeenCalledWith(FOR_MIA);
  });
});
