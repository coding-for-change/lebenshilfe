import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { UpdateSchoolAssistantInput } from "../schemas";
import type { SerializedProfile } from "../serialize";
import type { WorkshopOption } from "./wizard-types";

// Issue M13: text that is not a number of hours is never saved, neither as
// the number it starts with ("12abc" as 12) nor as "no hours" ("abc" clearing
// the stored 20). Whether the save is refused with a message or the field is
// marked invalid is up to the fix; the hours just must not change.
const updateSchoolAssistant = vi.hoisted(() =>
  vi.fn<
    (
      profileId: string,
      input: UpdateSchoolAssistantInput,
    ) => Promise<ActionResult<{ success: boolean }>>
  >(async () => ({ ok: true, data: { success: true } })),
);
vi.mock("../actions", () => ({
  updateSchoolAssistantAction: updateSchoolAssistant,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import { useSchoolAssistantEditor } from "./use-school-assistant-editor";

const WEEKLY_HOURS_INVALID =
  "Die Stunden pro Woche müssen eine Zahl sein, z. B. 20 oder 12,5.";
const WEEKLY_HOURS_TOO_PRECISE =
  "Die Stunden pro Woche dürfen höchstens zwei Nachkommastellen haben, z. B. 7,25.";

const PROFILE: SerializedProfile = {
  id: "profile-1",
  userId: "user-1",
  email: "erika.beispiel@example.test",
  name: "Erika Beispiel",
  status: "ACCEPTED",
  leosOne: false,
  outlook: false,
  weeklyHours: 20,
  zvNeuNachBescheid: false,
  zvNeuNote: null,
  introductionDay: null,
  pool: null,
  attendances: [],
};
const WORKSHOPS: WorkshopOption[] = [];

describe("useSchoolAssistantEditor: hours that are not a number", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(["12abc", "abc", "1.2.3", "12,5h", "7,125", "1.000"])(
    "does not save %j as the weekly hours",
    async (typed) => {
      const { result } = renderHook(() =>
        useSchoolAssistantEditor(PROFILE, WORKSHOPS),
      );
      act(() => result.current.update({ weeklyHours: typed }));

      await act(async () => {
        await result.current.save();
      });

      for (const [, patch] of updateSchoolAssistant.mock.calls) {
        expect(patch).not.toHaveProperty("weeklyHours");
      }
    },
  );

  it("refuses the save with a message, and keeps the text to correct", async () => {
    const { result } = renderHook(() =>
      useSchoolAssistantEditor(PROFILE, WORKSHOPS),
    );
    act(() => result.current.update({ weeklyHours: "abc", outlook: true }));
    // Text that can't be saved still counts as a change.
    expect(result.current.dirty).toBe(true);
    expect(result.current.errors).toEqual({});

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.save();
    });

    expect(saved).toBe(false);
    expect(updateSchoolAssistant).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(WEEKLY_HOURS_INVALID);
    expect(result.current.form?.weeklyHours).toBe("abc");
    expect(result.current.errors).toEqual({
      weeklyHours: WEEKLY_HOURS_INVALID,
    });

    // Corrected, it saves, together with the other change.
    act(() => result.current.update({ weeklyHours: "12,5" }));
    expect(result.current.errors).toEqual({});
    await act(async () => {
      saved = await result.current.save();
    });
    expect(saved).toBe(true);
    expect(updateSchoolAssistant).toHaveBeenCalledWith("profile-1", {
      weeklyHours: 12.5,
      outlook: true,
    });
  });

  // A third decimal can't be stored exactly: "7,125" would be saved as 7,13.
  it.each(["7,125", "1.000"])(
    "asks for at most two decimals in %j, and keeps the stored hours",
    async (typed) => {
      const { result } = renderHook(() =>
        useSchoolAssistantEditor(PROFILE, WORKSHOPS),
      );
      act(() => result.current.update({ weeklyHours: typed }));

      let saved: boolean | undefined;
      await act(async () => {
        saved = await result.current.save();
      });

      expect(saved).toBe(false);
      expect(updateSchoolAssistant).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(WEEKLY_HOURS_TOO_PRECISE);
      expect(result.current.errors).toEqual({
        weeklyHours: WEEKLY_HOURS_TOO_PRECISE,
      });
    },
  );

  // More whole hours than the limit are a number: the sheet sends them, and
  // the server refuses them with its limit ("Maximal 168 Stunden pro Woche.").
  it("sends 1000 hours to the server, which knows the limit", async () => {
    const { result } = renderHook(() =>
      useSchoolAssistantEditor(PROFILE, WORKSHOPS),
    );
    act(() => result.current.update({ weeklyHours: "1000" }));
    expect(result.current.errors).toEqual({});

    await act(async () => {
      await result.current.save();
    });

    expect(updateSchoolAssistant).toHaveBeenCalledWith("profile-1", {
      weeklyHours: 1000,
    });
  });
});
