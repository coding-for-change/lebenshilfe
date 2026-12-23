import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDetailEditor } from "./use-detail-editor";

// The editor behind the always-editable detail sheets (school, workshop,
// holiday plan, Schulbegleiter, the child's "Allgemeines"): the form starts
// from the server's snapshot and is saved only on "Speichern". The page loads
// its data again (AutoRefresh, after a save), which brings a new snapshot.

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

type School = { id: string; name: string; note: string | null };
type Form = { name: string; note: string };
type Patch = Partial<{ name: string; note: string | null }>;

const toForm = (s: School): Form => ({ name: s.name, note: s.note ?? "" });
const diff = (base: Form, next: Form): Patch | null => {
  const patch: Patch = {};
  if (next.name.trim() !== base.name.trim()) patch.name = next.name.trim();
  if (next.note !== base.note) patch.note = next.note || null;
  return Object.keys(patch).length > 0 ? patch : null;
};

const DEICH: School = {
  id: "school-deich",
  name: "Schule am Deich",
  note: null,
};
const BERG: School = { id: "school-berg", name: "Schule am Berg", note: "Neu" };

const persist = vi.fn<(patch: Patch) => Promise<void>>();

function renderEditor(entity: School | null) {
  let renders = 0;
  const view = renderHook(
    ({ school }: { school: School | null }) => {
      renders += 1;
      return useDetailEditor({
        entity: school,
        entityKey: school?.id,
        toForm,
        diff,
        persist,
      });
    },
    { initialProps: { school: entity } },
  );
  return {
    ...view,
    /** The page renders the sheet again, with this snapshot. */
    show: (school: School | null) => view.rerender({ school }),
    renders: () => renders,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  persist.mockResolvedValue(undefined);
});

describe("useDetailEditor", () => {
  it("starts from the snapshot, with nothing to save", () => {
    const { result } = renderEditor(DEICH);

    expect(result.current.form).toEqual({ name: "Schule am Deich", note: "" });
    expect(result.current.dirty).toBe(false);
  });

  it("has no form without an entity, and saves nothing", async () => {
    const { result } = renderEditor(null);

    act(() => result.current.update({ name: "Schule am Hafen" }));

    expect(result.current.form).toBeNull();
    expect(result.current.dirty).toBe(false);
    await expect(result.current.save()).resolves.toBe(false);
    expect(persist).not.toHaveBeenCalled();
  });

  it("saves only the changed fields", async () => {
    const { result } = renderEditor(DEICH);

    act(() => result.current.update({ note: "Aufzug" }));
    expect(result.current.dirty).toBe(true);
    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.save();
    });

    expect(saved).toBe(true);
    expect(persist).toHaveBeenCalledExactlyOnceWith({ note: "Aufzug" });
    expect(toast.success).toHaveBeenCalledWith("Änderungen gespeichert.");
  });

  it("takes a newer snapshot of the same entity while nothing is edited", () => {
    const { result, show } = renderEditor(DEICH);

    show({ ...DEICH, name: "Schule am Deich (Nord)" });

    expect(result.current.form).toEqual({
      name: "Schule am Deich (Nord)",
      note: "",
    });
    expect(result.current.dirty).toBe(false);
  });

  it("keeps unsaved edits over a newer snapshot, and compares them with it", () => {
    const { result, show } = renderEditor(DEICH);
    act(() => result.current.update({ note: "Aufzug" }));

    show({ ...DEICH, name: "Schule am Deich (Nord)" });

    expect(result.current.form).toEqual({
      name: "Schule am Deich",
      note: "Aufzug",
    });
    // The name differs from the newer snapshot too: saving would send it.
    expect(result.current.dirty).toBe(true);
  });

  it("drops the edits when another entity is shown", () => {
    const { result, show } = renderEditor(DEICH);
    act(() => result.current.update({ note: "Aufzug" }));

    show(BERG);

    expect(result.current.form).toEqual({
      name: "Schule am Berg",
      note: "Neu",
    });
    expect(result.current.dirty).toBe(false);
  });

  it("empties the form when the entity goes, and starts afresh when it comes back", () => {
    const { result, show } = renderEditor(DEICH);
    act(() => result.current.update({ note: "Aufzug" }));

    show(null);
    expect(result.current.form).toBeNull();
    expect(result.current.dirty).toBe(false);

    show(DEICH);
    expect(result.current.form).toEqual({ name: "Schule am Deich", note: "" });
    expect(result.current.dirty).toBe(false);
  });

  // A sheet that builds its entity anew on each of its own renders, with the
  // same values: the editor must not make it render without end.
  it("works for a caller that builds the entity anew on every render", () => {
    const { result, rerender } = renderHook(() =>
      useDetailEditor({
        entity: { ...DEICH },
        entityKey: DEICH.id,
        toForm,
        diff,
        persist,
      }),
    );

    rerender();
    expect(result.current.form).toEqual({ name: "Schule am Deich", note: "" });

    act(() => result.current.update({ note: "Aufzug" }));
    rerender();
    expect(result.current.form).toEqual({
      name: "Schule am Deich",
      note: "Aufzug",
    });
    expect(result.current.dirty).toBe(true);
  });

  // A new snapshot with the same values changes nothing on screen, so it
  // needs no render of its own, with or without edits.
  it("renders once for a new snapshot with the same values", () => {
    const { result, show, renders } = renderEditor({ ...DEICH });
    const before = renders();

    show({ ...DEICH });
    expect(renders()).toBe(before + 1);
    expect(result.current.dirty).toBe(false);

    act(() => result.current.update({ note: "Aufzug" }));
    const edited = renders();
    show({ ...DEICH });
    expect(renders()).toBe(edited + 1);
    expect(result.current.form).toEqual({
      name: "Schule am Deich",
      note: "Aufzug",
    });
  });
});
