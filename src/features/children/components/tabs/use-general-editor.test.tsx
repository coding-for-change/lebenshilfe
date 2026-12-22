import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { UpdateChildSchema, type UpdateChildInput } from "../../schemas";
import type { SerializedChild } from "../../serialize";

// The editor of the child's "Allgemeines" tab: on save it sends only the
// fields that changed. The Server Action is replaced by a mock that answers
// like the real one: ChildrenFacade.update parses the change with
// UpdateChildSchema, and serverAction returns its first message.
const updateChild = vi.hoisted(() =>
  vi.fn<
    (
      id: string,
      input: UpdateChildInput,
    ) => Promise<ActionResult<{ success: true }>>
  >(),
);
vi.mock("../../actions", () => ({ updateChildAction: updateChild }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import { useGeneralEditor } from "./use-general-editor";

const MIA: SerializedChild = {
  id: "child-1",
  firstName: "Mia",
  lastName: "Beispiel",
  leosOne: false,
  bescheid: null,
  sbIb: null,
  approvedDirectHours: 80,
  approvedIndirectHours: 4.5,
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

function renderEditor() {
  return renderHook(() => useGeneralEditor(MIA));
}

type Editor = ReturnType<typeof renderEditor>["result"];

async function editAndSave(
  result: Editor,
  edit: Parameters<Editor["current"]["update"]>[0],
) {
  act(() => result.current.update(edit));
  let saved: boolean | undefined;
  await act(async () => {
    saved = await result.current.save();
  });
  return saved;
}

describe("useGeneralEditor: the approved hours", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateChild.mockImplementation(async (_id, input) => {
      const parsed = UpdateChildSchema.safeParse(input);
      return parsed.success
        ? { ok: true, data: { success: true } }
        : { ok: false, error: parsed.error.issues[0].message };
    });
  });

  // A minus sign can be typed into the number field (#443). Before, the
  // negative value was sent as "no hours" and cleared the stored hours,
  // which "auffüllen" in the Kostenträger export fills up to.
  it.each(["approvedDirectHours", "approvedIndirectHours"] as const)(
    "sends a negative %s as typed, so it is refused and the stored hours stay",
    async (field) => {
      const { result } = renderEditor();

      const saved = await editAndSave(result, { [field]: "-80" });

      expect(updateChild).toHaveBeenCalledExactlyOnceWith(MIA.id, {
        [field]: -80,
      });
      expect(saved).toBe(false);
      expect(toast.error).toHaveBeenCalledWith(
        "Stunden dürfen nicht negativ sein.",
      );
      expect(toast.success).not.toHaveBeenCalled();
      // The value stays in the field for the admin to correct.
      expect(result.current.form?.[field]).toBe("-80");
      expect(result.current.dirty).toBe(true);
    },
  );

  it("clears the hours when the field is emptied", async () => {
    const { result } = renderEditor();

    expect(await editAndSave(result, { approvedDirectHours: "" })).toBe(true);

    expect(updateChild).toHaveBeenCalledExactlyOnceWith(MIA.id, {
      approvedDirectHours: null,
    });
    expect(toast.success).toHaveBeenCalledWith("Änderungen gespeichert.");
  });

  it("sends changed hours as a number", async () => {
    const { result } = renderEditor();

    expect(await editAndSave(result, { approvedIndirectHours: "6.5" })).toBe(
      true,
    );

    expect(updateChild).toHaveBeenCalledExactlyOnceWith(MIA.id, {
      approvedIndirectHours: 6.5,
    });
  });
});
