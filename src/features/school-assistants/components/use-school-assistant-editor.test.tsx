import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { UpdateSchoolAssistantInput } from "../schemas";
import type { SerializedProfile } from "../serialize";
import type { WorkshopOption } from "./wizard-types";

// The detail sheet's editor: it fills the form from the saved profile and, on
// save, sends only what changed. The Server Action is replaced by a mock
// that returns an ActionResult like the real one.
const updateSchoolAssistant = vi.hoisted(() =>
  vi.fn<
    (
      profileId: string,
      input: UpdateSchoolAssistantInput,
    ) => Promise<ActionResult<{ success: boolean }>>
  >(),
);
vi.mock("../actions", () => ({
  updateSchoolAssistantAction: updateSchoolAssistant,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import { useSchoolAssistantEditor } from "./use-school-assistant-editor";

const ZV_NOTE_REQUIRED =
  "Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist.";

const PROFILE: SerializedProfile = {
  id: "profile-1",
  userId: "user-1",
  email: "erika.beispiel@example.test",
  name: "Erika Beispiel",
  status: "ACCEPTED",
  leosOne: false,
  outlook: true,
  weeklyHours: 20,
  zvNeuNachBescheid: true,
  zvNeuNote: "Bescheid kommt im Januar",
  introductionDay: "2026-09-01",
  pool: null,
  attendances: [{ workshopId: "w-1", attendedOn: "2026-10-05" }],
};

// One array for every render: the hook rebuilds the form when it changes.
const WORKSHOPS: WorkshopOption[] = [
  { id: "w-1", name: "Erste Hilfe", description: null },
  { id: "w-2", name: "Deeskalation", description: null },
];

function renderEditor(profile: SerializedProfile | null = PROFILE) {
  return renderHook(
    ({ p }: { p: SerializedProfile | null }) =>
      useSchoolAssistantEditor(p, WORKSHOPS),
    { initialProps: { p: profile } },
  );
}

type Editor = ReturnType<typeof renderEditor>["result"];

async function save(result: Editor) {
  let saved: boolean | undefined;
  await act(async () => {
    saved = await result.current.save();
  });
  return saved;
}

/** Edits the form, saves, and returns what was sent. */
async function sentAfter(
  edit: Parameters<Editor["current"]["update"]>[0],
  profile: SerializedProfile = PROFILE,
) {
  const { result } = renderEditor(profile);
  act(() => result.current.update(edit));
  expect(await save(result)).toBe(true);
  expect(updateSchoolAssistant).toHaveBeenCalledTimes(1);
  const [profileId, patch] = updateSchoolAssistant.mock.calls[0];
  expect(profileId).toBe(profile.id);
  return patch;
}

describe("useSchoolAssistantEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateSchoolAssistant.mockResolvedValue({
      ok: true,
      data: { success: true },
    });
  });

  it("fills the form from the profile, with one row for every workshop", () => {
    const { result } = renderEditor();

    expect(result.current.form).toEqual({
      name: "Erika Beispiel",
      leosOne: false,
      outlook: true,
      weeklyHours: "20",
      zvNeuNachBescheid: true,
      zvNeuNote: "Bescheid kommt im Januar",
      introductionDay: "2026-09-01",
      workshops: [
        { workshopId: "w-1", selected: true, attendedOn: "2026-10-05" },
        { workshopId: "w-2", selected: false, attendedOn: "" },
      ],
    });
    expect(result.current.dirty).toBe(false);
  });

  it("shows empty fields for missing hours, note and introduction day", () => {
    const { result } = renderEditor({
      ...PROFILE,
      weeklyHours: null,
      zvNeuNachBescheid: false,
      zvNeuNote: null,
      introductionDay: null,
      attendances: [],
    });

    expect(result.current.form).toMatchObject({
      weeklyHours: "",
      zvNeuNote: "",
      introductionDay: "",
    });
  });

  it.each([
    ["spaces around the name", { name: " Erika Beispiel  " }],
    ["the same hours with a decimal comma", { weeklyHours: "20,0" }],
    ["the same note with spaces", { zvNeuNote: "Bescheid kommt im Januar " }],
  ])("sends nothing for %s", async (_why, edit) => {
    const { result } = renderEditor();

    act(() => result.current.update(edit));

    expect(result.current.dirty).toBe(false);
    expect(await save(result)).toBe(true);
    expect(updateSchoolAssistant).not.toHaveBeenCalled();
  });

  it("sends only the changed fields, trimmed, and confirms the save", async () => {
    const patch = await sentAfter({ name: "  Erika Neuname ", leosOne: true });

    expect(patch).toEqual({ name: "Erika Neuname", leosOne: true });
    expect(toast.success).toHaveBeenCalledWith("Änderungen gespeichert.");
  });

  it.each([
    ["12,5", 12.5],
    [" 7.25 ", 7.25],
    ["", null],
  ])("sends the hours %j as %j", async (typed, hours) => {
    expect(await sentAfter({ weeklyHours: typed })).toEqual({
      weeklyHours: hours,
    });
  });

  it("turning ZV off sends the switch and clears the note", async () => {
    // What the ZV switch in the detail sheet does when it is turned off.
    expect(
      await sentAfter({ zvNeuNachBescheid: false, zvNeuNote: "" }),
    ).toEqual({ zvNeuNachBescheid: false, zvNeuNote: null });
  });

  // "ZV neu nach Bescheid" needs a note, as in the wizard and on the server
  // (#434). The sheet refuses before sending anything.
  it.each([
    [
      "turning ZV on without a note",
      { ...PROFILE, zvNeuNachBescheid: false, zvNeuNote: null },
      { zvNeuNachBescheid: true },
    ],
    [
      "turning ZV on with a blank note",
      { ...PROFILE, zvNeuNachBescheid: false, zvNeuNote: null },
      { zvNeuNachBescheid: true, zvNeuNote: "   " },
    ],
    ["emptying the note while ZV stays on", PROFILE, { zvNeuNote: " " }],
  ])("refuses %s, and says so at the note", async (_why, profile, edit) => {
    const { result } = renderEditor(profile);
    act(() => result.current.update(edit));
    expect(result.current.dirty).toBe(true);

    expect(await save(result)).toBe(false);

    expect(updateSchoolAssistant).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(ZV_NOTE_REQUIRED);
    expect(result.current.errors).toEqual({ zvNeuNote: ZV_NOTE_REQUIRED });
  });

  it("turning ZV on with a note sends both", async () => {
    expect(
      await sentAfter(
        { zvNeuNachBescheid: true, zvNeuNote: " Bescheid kommt im März " },
        { ...PROFILE, zvNeuNachBescheid: false, zvNeuNote: null },
      ),
    ).toEqual({ zvNeuNachBescheid: true, zvNeuNote: "Bescheid kommt im März" });
  });

  it("saves other changes of a profile stored with ZV on and no note", async () => {
    // Saved before the rule applied to edits; the note is asked for only
    // when ZV or the note changes, as on the server.
    expect(
      await sentAfter(
        { outlook: false },
        { ...PROFILE, zvNeuNachBescheid: true, zvNeuNote: null },
      ),
    ).toEqual({ outlook: false });
  });

  it("shows the messages only for the profile whose save was refused", async () => {
    const other = { ...PROFILE, id: "profile-2", zvNeuNachBescheid: false };
    const { result, rerender } = renderEditor({
      ...PROFILE,
      zvNeuNachBescheid: false,
      zvNeuNote: null,
    });
    act(() => result.current.update({ zvNeuNachBescheid: true }));
    await save(result);
    expect(result.current.errors).toEqual({ zvNeuNote: ZV_NOTE_REQUIRED });

    rerender({ p: other });
    act(() => result.current.update({ zvNeuNachBescheid: true }));

    expect(result.current.errors).toEqual({});
  });

  it("sends a cleared introduction day as null", async () => {
    expect(await sentAfter({ introductionDay: "" })).toEqual({
      introductionDay: null,
    });
  });

  it.each([
    [
      "a new date",
      [
        { workshopId: "w-1", selected: true, attendedOn: "2026-10-06" },
        { workshopId: "w-2", selected: false, attendedOn: "" },
      ],
      [{ workshopId: "w-1", attendedOn: "2026-10-06" }],
    ],
    [
      "a ticked workshop without a date",
      [
        { workshopId: "w-1", selected: true, attendedOn: "2026-10-05" },
        { workshopId: "w-2", selected: true, attendedOn: "" },
      ],
      [{ workshopId: "w-1", attendedOn: "2026-10-05" }],
    ],
    [
      "a second workshop",
      [
        { workshopId: "w-1", selected: true, attendedOn: "2026-10-05" },
        { workshopId: "w-2", selected: true, attendedOn: "2026-11-03" },
      ],
      [
        { workshopId: "w-1", attendedOn: "2026-10-05" },
        { workshopId: "w-2", attendedOn: "2026-11-03" },
      ],
    ],
    [
      "an unticked workshop",
      [
        { workshopId: "w-1", selected: false, attendedOn: "2026-10-05" },
        { workshopId: "w-2", selected: false, attendedOn: "" },
      ],
      [],
    ],
  ])(
    "after %s, sends the whole set of attended workshops",
    async (_why, rows, sent) => {
      expect(await sentAfter({ workshops: rows })).toEqual({ workshops: sent });
    },
  );

  it("keeps the edits and shows the server's message when the save is refused", async () => {
    updateSchoolAssistant.mockResolvedValue({
      ok: false,
      error: "Schulbegleiter nicht gefunden.",
    });
    const { result } = renderEditor();
    act(() => result.current.update({ outlook: false }));

    expect(await save(result)).toBe(false);

    expect(toast.error).toHaveBeenCalledWith("Schulbegleiter nicht gefunden.");
    expect(result.current.form?.outlook).toBe(false);
    expect(result.current.dirty).toBe(true);
    expect(result.current.saving).toBe(false);
  });

  it("takes the saved profile as the new starting point", async () => {
    const { result, rerender } = renderEditor();
    act(() => result.current.update({ outlook: false }));
    await save(result);

    rerender({ p: { ...PROFILE, outlook: false } });

    expect(result.current.dirty).toBe(false);
    expect(result.current.form?.outlook).toBe(false);
  });

  it("has no form and saves nothing without a profile", async () => {
    const { result } = renderEditor(null);

    expect(result.current.form).toBe(null);
    expect(await save(result)).toBe(false);
    expect(updateSchoolAssistant).not.toHaveBeenCalled();
  });
});
