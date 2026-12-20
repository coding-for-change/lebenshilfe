import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The Server Actions the dialogs call (through runAction). They answer "no
// entries", which is enough to see which period was asked for.
const exportChild = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, data: { files: [], unsigned: [] } })),
);
const exportPool = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, data: { files: [], unsigned: [] } })),
);
vi.mock("../actions", () => ({
  generateCostBearerExportAction: exportChild,
  generatePoolExportAction: exportPool,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  // jsdom lacks these; Radix Select uses them when a list opens.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

// Berlin is UTC+1 in winter: 22:30 UTC on 30 November is 23:30 there, 23:30
// UTC already 00:30 on 1 December.
const NOV_30_2330_BERLIN = "2026-11-30T22:30:00.000Z";
const DEC_1_0030_BERLIN = "2026-11-30T23:30:00.000Z";
const DECEMBER = { year: 2026, month: 12 };

/** Loads the dialogs fresh at `loadedAt` (UTC), as when the page loads. */
async function loadDialogsAt(loadedAt: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(loadedAt) });
  vi.resetModules();
  const [{ CostBearerExportDialog }, { PoolExportDialog }] = await Promise.all([
    import("./cost-bearer-export-dialog"),
    import("./pool-export-dialog"),
  ]);
  return { CostBearerExportDialog, PoolExportDialog };
}

const dialogs = [
  [
    "a child's export dialog",
    async (loadedAt: string, openedAt = loadedAt) => {
      const { CostBearerExportDialog } = await loadDialogsAt(loadedAt);
      vi.setSystemTime(new Date(openedAt));
      render(
        <CostBearerExportDialog
          open
          onOpenChange={() => {}}
          childId="child-1"
          childName="Ben Beispiel"
        />,
      );
      return exportChild;
    },
  ],
  [
    "a pool's export",
    async (loadedAt: string, openedAt = loadedAt) => {
      const { PoolExportDialog } = await loadDialogsAt(loadedAt);
      vi.setSystemTime(new Date(openedAt));
      render(
        <PoolExportDialog
          poolId="pool-1"
          poolName="Pool Nord"
        />,
      );
      return exportPool;
    },
  ],
] as const;

describe.each(dialogs)("%s", (_, openDialog) => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("starts on December at 00:30 on 1 December in Berlin and exports it", async () => {
    const action = await openDialog(DEC_1_0030_BERLIN);
    const user = userEvent.setup();

    expect(screen.getByLabelText("Monat")).toHaveTextContent("Dezember");
    expect(screen.getByRole("combobox", { name: "" })).toHaveTextContent(
      "2026",
    );

    await user.click(screen.getByRole("button", { name: /Exportieren/ }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action).toHaveBeenCalledWith(
      expect.objectContaining({ from: DECEMBER, to: DECEMBER }),
    );
  });

  it("starts on the new month when opened after midnight on a page loaded before", async () => {
    await openDialog(NOV_30_2330_BERLIN, DEC_1_0030_BERLIN);

    expect(screen.getByLabelText("Monat")).toHaveTextContent("Dezember");
  });

  it("still starts on November at 23:30 on 30 November in Berlin", async () => {
    await openDialog(NOV_30_2330_BERLIN);

    expect(screen.getByLabelText("Monat")).toHaveTextContent("November");
  });
});

// #410, decided 2026-12-18: "auffüllen" bills hours nobody recorded, so the
// admin switches it on on purpose. The child's export dialog starts with it
// off.
describe("a child's export dialog: auffüllen", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("starts switched off, and tops up only once the admin switches it on", async () => {
    const { CostBearerExportDialog } = await loadDialogsAt(DEC_1_0030_BERLIN);
    render(
      <CostBearerExportDialog
        open
        onOpenChange={() => {}}
        childId="child-1"
        childName="Ben Beispiel"
      />,
    );
    const user = userEvent.setup();
    const fill = screen.getByRole("checkbox", {
      name: /Stunden mit indirekter Leistung auffüllen/,
    });
    const exportButton = screen.getByRole("button", { name: /Exportieren/ });

    expect(fill).not.toBeChecked();
    await user.click(exportButton);
    await waitFor(() => expect(exportChild).toHaveBeenCalledTimes(1));
    expect(exportChild).toHaveBeenLastCalledWith(
      expect.objectContaining({ fillWithIndirect: false }),
    );

    await user.click(fill);
    expect(fill).toBeChecked();
    await user.click(exportButton);
    await waitFor(() => expect(exportChild).toHaveBeenCalledTimes(2));
    expect(exportChild).toHaveBeenLastCalledWith(
      expect.objectContaining({ fillWithIndirect: true }),
    );
  });
});
