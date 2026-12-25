import { describe, expect, it, vi } from "vitest";
import {
  emptiedQuestion,
  savePlanChange,
  type PlanChangeUnconfirmed,
} from "./emptied-vertretungen";

// Before a plan change that leaves Vertretungen with nothing to cover, the
// calendar names them and asks.

const vertretung = (day: number) => ({
  date: `2026-11-${String(day).padStart(2, "0")}`,
  replacedName: "Anna Adler",
  substituteName: "Clara Klein",
});

describe("emptiedQuestion", () => {
  it("names the Vertretung with its day", () => {
    expect(emptiedQuestion([vertretung(23)])).toEqual({
      title: "Trotzdem speichern?",
      description: [
        "Nach dieser Änderung gibt es für eine Vertretung nichts mehr zu vertreten:",
        "• 23.11.2026: Clara Klein für Anna Adler",
        "Sie bleibt stehen, bis Sie sie löschen.",
      ].join("\n"),
      confirmLabel: "Trotzdem speichern",
    });
  });

  it("names the first five and counts the rest", () => {
    const lines = String(
      emptiedQuestion([2, 3, 4, 5, 6, 9, 10].map(vertretung)).description,
    ).split("\n");
    expect(lines[0]).toContain("für 7 Vertretungen");
    expect(lines[5]).toBe("• 06.11.2026: Clara Klein für Anna Adler");
    expect(lines[6]).toBe("• und 2 weitere");
    expect(lines[7]).toBe("Sie bleiben stehen, bis Sie sie löschen.");
    expect(lines).toHaveLength(8);
  });
});

describe("savePlanChange", () => {
  const unconfirmed: PlanChangeUnconfirmed = {
    success: false,
    emptied: [vertretung(23)],
  };
  const saved = { success: true as const, trimmed: false };
  const send = () =>
    vi.fn(async (confirmed?: true) => (confirmed ? saved : unconfirmed));

  it("asks nothing when the change empties no Vertretung", async () => {
    const ask = vi.fn(async () => true);
    expect(await savePlanChange(async () => saved, ask)).toEqual(saved);
    expect(ask).not.toHaveBeenCalled();
  });

  it("sends the change again, confirmed, after a yes", async () => {
    const ask = vi.fn(async () => true);
    const call = send();
    expect(await savePlanChange(call, ask)).toEqual(saved);
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      emptiedQuestion(unconfirmed.emptied),
    );
    expect(call.mock.calls).toEqual([[], [true]]);
  });

  it("saves nothing after a no", async () => {
    const call = send();
    expect(await savePlanChange(call, async () => false)).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
