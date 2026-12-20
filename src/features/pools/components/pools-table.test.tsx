import { render, screen, waitFor, within } from "@testing-library/react";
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
// them either way (tests/db/pools.test.ts).

// The pool to open, as the page's ?pool= link does.
const searchParams = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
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
vi.mock("../actions", () => ({
  createPoolAction: createPool,
  updatePoolAction: vi.fn(),
  deletePoolAction: vi.fn(),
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
  };
}

const NORD = pool("pool-nord", "Pool Nord", [mia]);
const SUED = pool("pool-sued", "Pool Süd", [ben]);

/** The pools page as the admin sees it, with one pool's details open. */
function renderPoolsPage({ open }: { open?: SerializedPool } = {}) {
  searchParams.current = new URLSearchParams(open ? { pool: open.id } : {});
  const user = userEvent.setup();
  render(
    <PoolsTable
      data={[NORD, SUED]}
      schoolOptions={[PARK, SEE]}
      costBearerOptions={[COST_BEARER]}
      childOptions={[ben, mia, tom, ida, lena]}
      assistantOptions={[anna, jan]}
    />,
  );
  return { user };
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
