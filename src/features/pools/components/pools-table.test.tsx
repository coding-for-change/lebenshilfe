import { screen, waitFor, within } from "@testing-library/react";
import { renderWithConfig } from "../../../../tests/config";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { SerializedPool } from "../serialize";
import type {
  CurrentPool,
  PoolAssistantOption,
  PoolChildOption,
} from "./types";

// The pools page with its two forms: the detail sheet that edits a pool, and
// the wizard that creates one. Both warn about members; the server takes
// them either way (tests/db/pools.test.ts). And the dialog that deletes a
// pool, which names its signed hours (#397).

// The pool to open, as the page's ?pool= link does.
const searchParams = vi.hoisted(() => ({ current: new URLSearchParams() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh }),
  useSearchParams: () => searchParams.current,
}));

// The Server Actions the forms call (through runAction), replaced by mocks
// the tests control. They return an ActionResult like the real ones.
type Done = ActionResult<{ success: true }>;
const createPool = vi.hoisted(() =>
  vi.fn<
    (input: {
      name: string;
      schoolId: string;
      kostentraegerId: string;
    }) => Promise<ActionResult<{ success: true; pool: { id: string } }>>
  >(),
);
const setPoolAssistants = vi.hoisted(() =>
  vi.fn<(input: { poolId: string; profileIds: string[] }) => Promise<Done>>(),
);
const setPoolChildren = vi.hoisted(() =>
  vi.fn<(input: { poolId: string; childIds: string[] }) => Promise<Done>>(),
);
const deletePool = vi.hoisted(() =>
  vi.fn<(id: string, input?: { confirmation?: string }) => Promise<Done>>(),
);
vi.mock("../actions", () => ({
  createPoolAction: createPool,
  updatePoolAction: vi.fn(),
  deletePoolAction: deletePool,
  setPoolChildrenAction: setPoolChildren,
  setPoolAssistantsAction: setPoolAssistants,
}));
vi.mock("@/features/kostentraeger-export", () => ({
  PoolExportDialog: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import {
  POOL_CHANGED_DURING_DELETION,
  POOL_DELETION_CONFIRMATION_MISMATCH,
  POOL_DELETION_CONFIRMATION_PHRASE,
} from "../schemas";
import { PoolsTable } from "./pools-table";

const PARK = { id: "school-park", name: "Schule am Park" };
const SEE = { id: "school-see", name: "Schule am See" };
const COST_BEARER = { id: "cost-bearer-nord", name: "Kostenträger Nord" };

function child(
  id: string,
  firstName: string,
  lastName: string,
  schoolId: string | null,
  pool: CurrentPool = null,
): PoolChildOption {
  return { id, firstName, lastName, schoolId, pool };
}

const IN_NORD = { id: "pool-nord", name: "Pool Nord" };
const IN_SUED = { id: "pool-sued", name: "Pool Süd" };

// Ben and Mia go to the pools' school, Tom and Ida to another one, Lena's
// school is not known. Ben is in Pool Süd, Mia in Pool Nord.
const ben = child("child-ben", "Ben", "Adler", PARK.id, IN_SUED);
const mia = child("child-mia", "Mia", "Kahn", PARK.id, IN_NORD);
const tom = child("child-tom", "Tom", "Weber", SEE.id);
const ida = child("child-ida", "Ida", "Wolf", SEE.id);
const lena = child("child-lena", "Lena", "Berg", null);

// Anna works in Pool Nord, Jan in no pool.
const anna: PoolAssistantOption = {
  id: "sb-anna",
  name: "Anna Schulz",
  email: "anna@example.org",
  pool: IN_NORD,
};
const jan: PoolAssistantOption = {
  id: "sb-jan",
  name: "Jan Vogel",
  email: "jan@example.org",
  pool: null,
};

function pool(
  id: string,
  name: string,
  children: PoolChildOption[],
  signedMinutes = 0,
): SerializedPool {
  return {
    id,
    name,
    school: PARK,
    costBearer: COST_BEARER,
    children,
    assistants: [],
    childCount: children.length,
    assistantCount: 0,
    signedMinutes,
  };
}

const NORD = pool("pool-nord", "Pool Nord", [mia]);
const SUED = pool("pool-sued", "Pool Süd", [ben]);

/** The pools page as the admin sees it, with one pool's details open. */
function renderPoolsPage({
  open,
  data = [NORD, SUED],
}: { open?: SerializedPool; data?: SerializedPool[] } = {}) {
  searchParams.current = new URLSearchParams(open ? { pool: open.id } : {});
  const user = userEvent.setup();
  const view = renderWithConfig(
    <PoolsTable
      data={data}
      schoolOptions={[PARK, SEE]}
      costBearerOptions={[COST_BEARER]}
      childOptions={[ben, mia, tom, ida, lena]}
      assistantOptions={[anna, jan]}
    />,
  );
  // Renders the page again with new data, as router.refresh() does.
  function rerenderWith(next: SerializedPool[]) {
    view.rerender(
      <PoolsTable
        data={next}
        schoolOptions={[PARK, SEE]}
        costBearerOptions={[COST_BEARER]}
        childOptions={[ben, mia, tom, ida, lena]}
        assistantOptions={[]}
      />,
    );
  }
  return { user, rerenderWith };
}

/** Picks a child in the form's "Kind" list and returns that list's option. */
async function addChild(
  user: ReturnType<typeof userEvent.setup>,
  form: HTMLElement,
  name: string,
) {
  await user.click(within(form).getByRole("button", { name: "Kind" }));
  const option = await screen.findByRole("option", { name: new RegExp(name) });
  const text = option.textContent;
  await user.click(option);
  return text;
}

/** Chooses an option of a combobox (school or cost bearer). */
async function choose(
  user: ReturnType<typeof userEvent.setup>,
  form: HTMLElement,
  field: string,
  option: string,
) {
  await user.click(within(form).getByRole("combobox", { name: field }));
  await user.click(await screen.findByRole("option", { name: option }));
}

/**
 * Opens the new-pool wizard, fills in "Pool West" at Schule am Park and goes
 * on to the children step. Returns the wizard.
 */
async function startNewPool(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getAllByRole("button", { name: "Neuen Pool anlegen" })[0],
  );
  const wizard = screen.getByRole("dialog");
  await user.type(within(wizard).getByLabelText("Name"), "Pool West");
  await choose(user, wizard, "Schule", PARK.name);
  await choose(user, wizard, "Kostenträger", COST_BEARER.name);
  await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
  return wizard;
}

const OTHER_SCHOOL = /anderen Schule/;

beforeEach(() => {
  vi.clearAllMocks();
  setPoolChildren.mockResolvedValue({ ok: true, data: { success: true } });
  deletePool.mockResolvedValue({ ok: true, data: { success: true } });
  createPool.mockResolvedValue({
    ok: true,
    data: { success: true, pool: { id: "pool-neu" } },
  });
  setPoolAssistants.mockResolvedValue({ ok: true, data: { success: true } });
});

// M5, decided 2026-12-18: warn when a child or Schulbegleiter joining the pool
// is in another pool, which they leave on saving (#425). The detail sheet asks
// before it saves; the wizard names them in its summary, before "Anlegen".
describe("PoolsTable: a member of another pool", () => {
  const MIA_MOVES =
    "Mia Kahn ist bereits im Pool „Pool Nord“ und wird dort entfernt.";
  const ANNA_MOVES =
    "Anna Schulz ist bereits im Pool „Pool Nord“ und wird dort entfernt.";
  const MOVES = /ist bereits im Pool/;

  /** Picks a Schulbegleiter in the form's "Schulbegleiter" list. */
  async function addAssistant(
    user: ReturnType<typeof userEvent.setup>,
    form: HTMLElement,
    name: string,
  ) {
    await user.click(
      within(form).getByRole("button", { name: "Schulbegleiter" }),
    );
    await user.click(
      await screen.findByRole("option", { name: new RegExp(name) }),
    );
  }

  it("names a child of another pool in the details, and saves only after the admin confirms", async () => {
    const { user } = renderPoolsPage({ open: SUED });
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByText(MOVES)).not.toBeInTheDocument();

    await addChild(user, sheet, "Mia Kahn");
    expect(within(sheet).getByText(MIA_MOVES)).toBeInTheDocument();
    // Tom comes from another school but from no pool: the school warning
    // names him, the pool warning does not. Ben is in this pool already.
    await addChild(user, sheet, "Tom Weber");
    expect(
      within(sheet).getByText(
        "Tom Weber gehört zu einer anderen Schule als der Pool.",
      ),
    ).toBeInTheDocument();
    expect(within(sheet).getAllByText(MOVES)).toHaveLength(1);

    // Saving asks first; "Abbrechen" saves nothing.
    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));
    let confirm = screen.getByRole("dialog", {
      name: "Pool-Wechsel bestätigen",
    });
    expect(within(confirm).getByText(MIA_MOVES)).toBeInTheDocument();
    await user.click(
      within(confirm).getByRole("button", { name: "Abbrechen" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Pool-Wechsel bestätigen" }),
    ).not.toBeInTheDocument();
    expect(setPoolChildren).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));
    confirm = screen.getByRole("dialog", { name: "Pool-Wechsel bestätigen" });
    await user.click(
      within(confirm).getByRole("button", { name: "Speichern" }),
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Gespeichert."),
    );
    expect(setPoolChildren).toHaveBeenCalledTimes(1);
    expect(setPoolChildren).toHaveBeenCalledWith({
      poolId: SUED.id,
      childIds: [ben.id, mia.id, tom.id],
    });
  });

  it("names a Schulbegleiter of another pool in the details, and saves only after the admin confirms", async () => {
    const { user } = renderPoolsPage({ open: SUED });
    const sheet = screen.getByRole("dialog");

    await addAssistant(user, sheet, "Anna Schulz");
    await addAssistant(user, sheet, "Jan Vogel");
    expect(within(sheet).getByText(ANNA_MOVES)).toBeInTheDocument();
    expect(within(sheet).getAllByText(MOVES)).toHaveLength(1);

    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));
    expect(setPoolAssistants).not.toHaveBeenCalled();
    const confirm = screen.getByRole("dialog", {
      name: "Pool-Wechsel bestätigen",
    });
    expect(within(confirm).getByText(ANNA_MOVES)).toBeInTheDocument();
    await user.click(
      within(confirm).getByRole("button", { name: "Speichern" }),
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Gespeichert."),
    );
    expect(setPoolAssistants).toHaveBeenCalledWith({
      poolId: SUED.id,
      profileIds: [anna.id, jan.id],
    });
    expect(setPoolChildren).not.toHaveBeenCalled();
  });

  it("saves without asking when no one leaves another pool", async () => {
    const { user } = renderPoolsPage({ open: SUED });
    const sheet = screen.getByRole("dialog");

    await addAssistant(user, sheet, "Jan Vogel");
    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Gespeichert."),
    );
    expect(
      screen.queryByRole("dialog", { name: "Pool-Wechsel bestätigen" }),
    ).not.toBeInTheDocument();
    expect(setPoolAssistants).toHaveBeenCalledWith({
      poolId: SUED.id,
      profileIds: [jan.id],
    });
  });

  it("names them in the new-pool wizard, on their steps and in the summary before the pool is created", async () => {
    const { user } = renderPoolsPage();
    const wizard = await startNewPool(user);

    await addChild(user, wizard, "Mia Kahn");
    expect(within(wizard).getByText(MIA_MOVES)).toBeInTheDocument();
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    await addAssistant(user, wizard, "Anna Schulz");
    expect(within(wizard).getByText(ANNA_MOVES)).toBeInTheDocument();
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));

    expect(within(wizard).getByText(MIA_MOVES)).toBeInTheDocument();
    expect(within(wizard).getByText(ANNA_MOVES)).toBeInTheDocument();
    expect(createPool).not.toHaveBeenCalled();
    await user.click(within(wizard).getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Pool „Pool West" angelegt.'),
    );
    expect(setPoolChildren).toHaveBeenCalledWith({
      poolId: "pool-neu",
      childIds: [mia.id],
    });
    expect(setPoolAssistants).toHaveBeenCalledWith({
      poolId: "pool-neu",
      profileIds: [anna.id],
    });
  });
});

// M5, decided 2026-12-18: warn when a child comes from another school, and
// save anyway (#425).
describe("PoolsTable: a child of another school", () => {
  it("is marked in the pool's details, named in a warning, and saved when the admin goes ahead", async () => {
    const { user } = renderPoolsPage({ open: SUED });
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByText(OTHER_SCHOOL)).not.toBeInTheDocument();

    // The list marks Tom before he is picked; Lena, whose school is not
    // known, is not marked.
    expect(await addChild(user, sheet, "Tom Weber")).toBe(
      "Tom WeberAndere Schule",
    );
    expect(
      within(sheet).getByText(
        "Tom Weber gehört zu einer anderen Schule als der Pool.",
      ),
    ).toBeInTheDocument();
    expect(within(sheet).getByText("Andere Schule")).toBeInTheDocument();

    expect(await addChild(user, sheet, "Lena Berg")).toBe("Lena Berg");
    expect(within(sheet).getAllByText(OTHER_SCHOOL)).toHaveLength(1);

    await addChild(user, sheet, "Ida Wolf");
    expect(
      within(sheet).getByText(
        "2 Kinder gehören zu einer anderen Schule als der Pool: Tom Weber, Ida Wolf.",
      ),
    ).toBeInTheDocument();
    expect(within(sheet).getAllByText("Andere Schule")).toHaveLength(2);

    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Gespeichert."),
    );
    expect(setPoolChildren).toHaveBeenCalledWith({
      poolId: SUED.id,
      childIds: [ben.id, tom.id, lena.id, ida.id],
    });
  });

  it("is warned about in the details when the pool moves to another school", async () => {
    const { user } = renderPoolsPage({ open: SUED });
    const sheet = screen.getByRole("dialog");

    await choose(user, sheet, "Schule", SEE.name);

    expect(
      within(sheet).getByText(
        "Ben Adler gehört zu einer anderen Schule als der Pool.",
      ),
    ).toBeInTheDocument();
  });

  it("is named in the new-pool wizard, on the children step and in the summary, and the pool is created with it", async () => {
    const { user } = renderPoolsPage();
    const wizard = await startNewPool(user);

    expect(await addChild(user, wizard, "Tom Weber")).toBe(
      "Tom WeberAndere Schule",
    );
    const warning = "Tom Weber gehört zu einer anderen Schule als der Pool.";
    expect(within(wizard).getByText(warning)).toBeInTheDocument();
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    expect(within(wizard).getByText(warning)).toBeInTheDocument();

    await user.click(within(wizard).getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Pool „Pool West" angelegt.'),
    );
    expect(createPool).toHaveBeenCalledWith({
      name: "Pool West",
      schoolId: PARK.id,
      kostentraegerId: COST_BEARER.id,
    });
    expect(setPoolChildren).toHaveBeenCalledWith({
      poolId: "pool-neu",
      childIds: [tom.id],
    });
  });
});

// M1, decided 2026-12-18 (#397): a pool's signed hours stay in the database
// when it is deleted, but no export bills them any more. The dialog names
// them and asks for a typed sentence; without signed hours it asks as before.
describe("PoolsTable: deleting a pool", () => {
  // 4 h on Monday, 2 November, and 3.5 h on Tuesday.
  const SIGNED = pool("pool-signed", "Pool Ost", [], 4 * 60 + 3.5 * 60);
  const CONFIRM_LABEL = "Zum Bestätigen diesen Satz eintippen:";

  /** Opens the delete dialog from the pool's row menu (table view). */
  async function openDeleteDialog(
    user: ReturnType<typeof userEvent.setup>,
    name: string,
  ) {
    const row = screen.getByRole("row", { name: new RegExp(name) });
    await user.click(within(row).getByRole("button", { name: "Aktionen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Löschen" }));
    return screen.findByRole("dialog", { name: "Pool löschen?" });
  }

  it("names the signed hours, no longer says they are kept, and deletes only after the sentence is typed", async () => {
    const { user } = renderPoolsPage({ data: [NORD, SIGNED] });
    const dialog = await openDeleteDialog(user, "Pool Ost");
    const deleteButton = within(dialog).getByRole("button", {
      name: "Löschen",
    });

    expect(dialog).toHaveTextContent(
      "Dieser Pool hat 7,5 unterschriebene Stunden (alle Monate). Nach dem Löschen kann für diese Stunden kein Einsatznachweis mehr erstellt werden. Bereits erstellte Einsatznachweise bleiben gültig, und die Einträge bleiben gespeichert.",
    );
    expect(dialog).not.toHaveTextContent("bleiben erhalten");
    const input = within(dialog).getByLabelText(CONFIRM_LABEL);
    expect(input).toHaveAccessibleDescription(
      POOL_DELETION_CONFIRMATION_PHRASE,
    );
    expect(deleteButton).toBeDisabled();

    // A part of the sentence is not enough.
    await user.type(input, "Ich bestätige, dass diese Stunden danach");
    expect(deleteButton).toBeDisabled();
    await user.click(deleteButton);
    expect(deletePool).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, POOL_DELETION_CONFIRMATION_PHRASE);
    expect(deleteButton).toBeEnabled();
    expect(within(dialog).getByText("Satz stimmt überein.")).toBeVisible();

    await user.click(deleteButton);

    expect(deletePool).toHaveBeenCalledWith(SIGNED.id, {
      confirmation: POOL_DELETION_CONFIRMATION_PHRASE,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Pool „Pool Ost" wurde entfernt.',
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Pool löschen?" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("accepts the sentence without umlauts, commas and capitals", async () => {
    const { user } = renderPoolsPage({ data: [SIGNED] });
    const dialog = await openDeleteDialog(user, "Pool Ost");
    const typed =
      "ich bestaetige dass diese stunden danach nicht mehr abgerechnet werden koennen";

    await user.type(within(dialog).getByLabelText(CONFIRM_LABEL), typed);
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    expect(deletePool).toHaveBeenCalledWith(SIGNED.id, {
      confirmation: typed,
    });
  });

  it("names a single signed hour in the singular", async () => {
    const { user } = renderPoolsPage({
      data: [pool("pool-one", "Pool Eins", [], 60)],
    });
    const dialog = await openDeleteDialog(user, "Pool Eins");

    expect(dialog).toHaveTextContent(
      "Dieser Pool hat 1 unterschriebene Stunde (alle Monate).",
    );
  });

  it("asks a pool without signed hours as before, with no sentence", async () => {
    const { user } = renderPoolsPage();
    const dialog = await openDeleteDialog(user, "Pool Nord");

    expect(dialog).toHaveTextContent(
      "Pool Nord wird gelöscht. Zugeordnete Kinder und Schulbegleiter werden aus dem Pool entfernt (aber nicht gelöscht). Bereits erfasste Einsätze bleiben erhalten.",
    );
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    expect(deletePool).toHaveBeenCalledWith(NORD.id, {
      confirmation: undefined,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Pool „Pool Nord" wurde entfernt.',
      ),
    );
  });

  it("shows the hours and asks for the sentence when the server found signed hours the page did not show yet", async () => {
    deletePool.mockResolvedValue({
      ok: false,
      error: POOL_DELETION_CONFIRMATION_MISMATCH,
    });
    const { user, rerenderWith } = renderPoolsPage();
    const dialog = await openDeleteDialog(user, "Pool Nord");

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        POOL_DELETION_CONFIRMATION_MISMATCH,
      ),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();

    // The refreshed page brings the pool's hours; the dialog stays open.
    rerenderWith([{ ...NORD, signedMinutes: 90 }, SUED]);
    const reloaded = screen.getByRole("dialog", { name: "Pool löschen?" });
    expect(reloaded).toHaveTextContent("1,5 unterschriebene Stunden");
    expect(within(reloaded).getByLabelText(CONFIRM_LABEL)).toBeVisible();
    expect(
      within(reloaded).getByRole("button", { name: "Löschen" }),
    ).toBeDisabled();
  });

  it("loads the page again when a member joined the pool while it was deleted, so the admin checks the pool as it is now", async () => {
    deletePool.mockResolvedValue({
      ok: false,
      error: POOL_CHANGED_DURING_DELETION,
    });
    const { user } = renderPoolsPage();
    const dialog = await openDeleteDialog(user, "Pool Nord");

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(POOL_CHANGED_DURING_DELETION),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "Pool löschen?" }),
    ).toBeInTheDocument();
  });

  it("shows any other refusal and stays open, without loading the page again", async () => {
    deletePool.mockResolvedValue({ ok: false, error: "Pool nicht gefunden." });
    const { user } = renderPoolsPage();
    const dialog = await openDeleteDialog(user, "Pool Nord");

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Pool nicht gefunden."),
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "Pool löschen?" }),
    ).toBeInTheDocument();
  });
});

// Each opening of a form starts afresh (#538): the new-pool wizard is mounted
// anew, and the details take the pool's saved values whenever they get a pool.
describe("PoolsTable: each opening starts afresh", () => {
  const row = (name: string) =>
    screen.getByRole("row", { name: new RegExp(name) });

  async function openDetails(
    user: ReturnType<typeof userEvent.setup>,
    name: string,
  ) {
    await user.click(within(row(name)).getByText(name));
    return screen.getByRole("dialog");
  }

  it("opens the new-pool wizard empty, on its first step", async () => {
    const { user } = renderPoolsPage();
    const wizard = await startNewPool(user);
    expect(
      within(wizard).getByRole("button", { name: "Zurück" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(
      screen.getAllByRole("button", { name: "Neuen Pool anlegen" })[0],
    );

    const again = screen.getByRole("dialog");
    expect(within(again).getByLabelText("Name")).toHaveValue("");
    expect(
      within(again).getByRole("combobox", { name: "Schule" }),
    ).not.toHaveTextContent(PARK.name);
    expect(
      within(again).getByRole("button", { name: "Abbrechen" }),
    ).toBeVisible();
  });

  it("shows each pool's saved values, and drops what was not saved when it opens again", async () => {
    const nordWithAnna = { ...NORD, assistants: [anna], assistantCount: 1 };
    const { user } = renderPoolsPage({ data: [nordWithAnna, SUED] });

    let sheet = await openDetails(user, "Pool Nord");
    const name = within(sheet).getByLabelText("Name");
    expect(name).toHaveValue("Pool Nord");
    expect(within(sheet).getByText("Anna Schulz")).toBeInTheDocument();
    await user.clear(name);
    await user.type(name, "Pool Nordost");
    await addChild(user, sheet, "Tom Weber");
    await user.click(
      within(sheet).getByRole("button", { name: "Schulbegleiter" }),
    );
    await user.click(await screen.findByRole("option", { name: /Jan Vogel/ }));
    expect(within(sheet).getByText("Jan Vogel")).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", { name: "Speichern" }),
    ).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    sheet = await openDetails(user, "Pool Süd");
    expect(within(sheet).getByLabelText("Name")).toHaveValue("Pool Süd");
    expect(within(sheet).getByText("Ben Adler")).toBeInTheDocument();
    expect(within(sheet).queryByText("Tom Weber")).toBeNull();
    expect(within(sheet).queryByText("Anna Schulz")).toBeNull();
    expect(within(sheet).queryByText("Jan Vogel")).toBeNull();
    await user.keyboard("{Escape}");

    sheet = await openDetails(user, "Pool Nord");
    expect(within(sheet).getByLabelText("Name")).toHaveValue("Pool Nord");
    expect(within(sheet).queryByText("Tom Weber")).toBeNull();
    expect(within(sheet).getByText("Anna Schulz")).toBeInTheDocument();
    expect(within(sheet).queryByText("Jan Vogel")).toBeNull();
    expect(
      within(sheet).getByRole("button", { name: "Speichern" }),
    ).toBeDisabled();
  });

  it("opens on Allgemein again after the admin looked at the export", async () => {
    const { user } = renderPoolsPage();

    let sheet = await openDetails(user, "Pool Nord");
    await user.click(within(sheet).getByRole("tab", { name: "Export" }));
    expect(within(sheet).getByRole("tab", { name: "Export" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Escape}");

    sheet = await openDetails(user, "Pool Nord");
    expect(
      within(sheet).getByRole("tab", { name: "Allgemein" }),
    ).toHaveAttribute("aria-selected", "true");
  });
});
