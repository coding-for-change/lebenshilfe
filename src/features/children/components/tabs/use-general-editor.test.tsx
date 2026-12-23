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

  // A minus sign can be typed into the field (#443). Before, the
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

  // #577: the fields were number fields, which hand over an empty value for
  // text they can't read ("--80", a lone "-"), and the editor sent that as
  // "no hours", cleared the stored hours and said "Änderungen gespeichert.".
  // The leave dialog's "Speichern" calls this save directly, without the
  // browser's check of a number field. Now the save itself refuses, and
  // nothing is sent.
  it.each([
    [
      "--80",
      "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
    ],
    [
      "-",
      "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
    ],
    [
      "80 Std.",
      "Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
    ],
    // The column holds two decimals; 6.555 was stored as 6.56.
    [
      "6,555",
      "Die genehmigte direkte Leistung muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5.",
    ],
    // The number field allowed whole and half hours only (step 0.5), but
    // only its own submit checked that.
    [
      "6,25",
      "Die genehmigte direkte Leistung muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5.",
    ],
  ])(
    "refuses the direct hours %j, sends nothing, and keeps the text",
    async (raw, message) => {
      const { result } = renderEditor();

      const saved = await editAndSave(result, { approvedDirectHours: raw });

      expect(saved).toBe(false);
      expect(updateChild).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(message);
      expect(toast.success).not.toHaveBeenCalled();
      expect(result.current.form?.approvedDirectHours).toBe(raw);
      // Closing the sheet still asks what to do with it.
      expect(result.current.dirty).toBe(true);
    },
  );

  it("names the indirect hours when they can't be read", async () => {
    const { result } = renderEditor();

    expect(await editAndSave(result, { approvedIndirectHours: "4,5,0" })).toBe(
      false,
    );

    expect(updateChild).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Die genehmigte indirekte Leistung muss eine Zahl sein, z. B. 80 oder 12,5.",
    );
  });

  it("reads a decimal comma", async () => {
    const { result } = renderEditor();

    expect(await editAndSave(result, { approvedDirectHours: "80,5" })).toBe(
      true,
    );

    expect(updateChild).toHaveBeenCalledExactlyOnceWith(MIA.id, {
      approvedDirectHours: 80.5,
    });
  });

  it("sends nothing for hours typed differently but the same", async () => {
    const { result } = renderEditor();

    act(() => result.current.update({ approvedIndirectHours: "4,50" }));

    expect(result.current.dirty).toBe(false);
  });

  // Hours stored before the rule (here 6.25) stay as they are, also when
  // typed again with a comma: only a changed field is checked, so the other
  // fields can still be saved.
  it("saves another field of a child whose stored hours are quarter hours", async () => {
    const { result } = renderHook(() =>
      useGeneralEditor({ ...MIA, approvedDirectHours: 6.25 }),
    );

    expect(
      await editAndSave(result, {
        approvedDirectHours: "6,25",
        bemerkung: "Neu",
      }),
    ).toBe(true);

    expect(updateChild).toHaveBeenCalledExactlyOnceWith(MIA.id, {
      bemerkung: "Neu",
    });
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
