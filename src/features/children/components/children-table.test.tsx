import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SerializedChild } from "../serialize";

// The children page: the wizard that creates a child, and the child's details,
// which other admin pages open with a link (?childId=…&tab=…), such as the
// flags of /admin/handlungsbedarf.

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
const searchParams = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/admin/children",
  useSearchParams: () => searchParams.current,
}));
vi.mock("../actions", () => ({ createChildAction: vi.fn() }));
vi.mock("@/features/schools", () => ({ SchoolSelect: () => null }));
vi.mock("@/features/cost-bearers", () => ({ CostBearerCombobox: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The details have tests of their own (child-detail-sheet.test.tsx). Here
// they say whose details are open, on which tab, and can be closed.
vi.mock("./child-detail-sheet", () => ({
  ChildDetailSheet: ({
    child,
    open,
    tab,
    onOpenChange,
  }: {
    child: SerializedChild | null;
    open: boolean;
    tab: string;
    onOpenChange: (open: boolean) => void;
  }) =>
    open && child ? (
      <section aria-label="Details">
        <p>
          {child.firstName} {child.lastName}: {tab}
        </p>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
        >
          Details schließen
        </button>
      </section>
    ) : null,
}));

import { ChildrenTable } from "./children-table";

function child(id: string, firstName: string): SerializedChild {
  return {
    id,
    firstName,
    lastName: "Beispiel",
    leosOne: false,
    bescheid: null,
    sbIb: null,
    approvedDirectHours: null,
    approvedIndirectHours: null,
    vorviertelstunde: false,
    nachviertelstunde: false,
    ausflugSchullandheim: false,
    schweigepflichtsentbindung: false,
    bemerkung: null,
    school: null,
    costBearer: null,
    pool: null,
    assignmentSources: [],
    schedulePlans: [],
    scheduleDays: [],
    absences: [],
    vertretungen: [],
  };
}

const MIA = child("child-mia", "Mia");
const TOM = child("child-tom", "Tom");

function renderChildrenPage() {
  const user = userEvent.setup();
  const table = () => (
    <ChildrenTable
      data={[MIA, TOM]}
      costBearerOptions={[]}
      schoolAssistantOptions={[]}
      schoolOptions={[]}
    />
  );
  const view = render(table());
  return {
    user,
    /** The admin follows a link to this page with `query`. */
    follow(query: Record<string, string>) {
      searchParams.current = new URLSearchParams(query);
      view.rerender(table());
    },
  };
}

const details = () => screen.queryByRole("region", { name: "Details" });

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.current = new URLSearchParams();
});

// The wizard is mounted anew each time it opens (#538).
describe("ChildrenTable: the new-child wizard", () => {
  const openWizard = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(
      screen.getAllByRole("button", { name: "Neues Kind anlegen" })[0],
    );

  it("starts empty, on its first step, each time it opens", async () => {
    const { user } = renderChildrenPage();

    await openWizard(user);
    let wizard = screen.getByRole("dialog");
    await user.type(within(wizard).getByLabelText(/Vorname/), "Lena");
    await user.type(within(wizard).getByLabelText(/Nachname/), "Muster");
    await user.click(within(wizard).getByRole("button", { name: "Weiter" }));
    expect(
      within(wizard).getByRole("button", { name: "Zurück" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await openWizard(user);
    wizard = screen.getByRole("dialog");
    expect(within(wizard).getByLabelText(/Vorname/)).toHaveValue("");
    expect(within(wizard).getByLabelText(/Nachname/)).toHaveValue("");
    expect(
      within(wizard).getByRole("button", { name: "Abbrechen" }),
    ).toBeVisible();
  });
});

describe("ChildrenTable: a link to a child's details", () => {
  it("opens the details the page was loaded with", () => {
    searchParams.current = new URLSearchParams({
      childId: MIA.id,
      tab: "history",
    });
    renderChildrenPage();

    expect(details()).toHaveTextContent("Mia Beispiel: history");
  });

  it("opens the linked child's details, on the linked tab, when the admin follows a link on the page", () => {
    const { follow } = renderChildrenPage();
    expect(details()).toBeNull();

    follow({ childId: TOM.id, tab: "calendar" });

    expect(details()).toHaveTextContent("Tom Beispiel: calendar");
  });

  it("opens the details again when the same link is followed after they were closed", async () => {
    searchParams.current = new URLSearchParams({
      childId: MIA.id,
      tab: "calendar",
    });
    const { user, follow } = renderChildrenPage();
    await user.click(screen.getByRole("button", { name: "Details schließen" }));
    expect(details()).toBeNull();
    expect(router.replace).toHaveBeenCalledWith("/admin/children");

    follow({ childId: MIA.id, tab: "calendar" });

    expect(details()).toHaveTextContent("Mia Beispiel: calendar");
  });

  it("keeps the open details on their tab for a link that names neither", async () => {
    searchParams.current = new URLSearchParams({
      childId: MIA.id,
      tab: "history",
    });
    const { follow } = renderChildrenPage();

    follow({});

    expect(details()).toHaveTextContent("Mia Beispiel: history");
  });
});
