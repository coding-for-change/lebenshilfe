import { describe, expect, it } from "vitest";
import { restoreQuestion, type RestoreWithdrawal } from "./restore-question";

const restored = {
  date: "2026-11-02" as const,
  type: "WORK",
  userName: "Sam Muster",
  signed: false,
};
const NOVEMBER = { year: 2026, month: 11 };
const NOTE =
  "Der November 2026 ist bereits an die Lehrkraft übergeben. Der wiederhergestellte Eintrag ist in der unterschriebenen Monatssumme nicht enthalten.";
const correction: RestoreWithdrawal = {
  id: "c",
  userName: "Sam Muster",
  date: "2026-11-02",
  startTime: "08:00",
  endTime: "13:00",
  confirmed: false,
  isCorrection: true,
};

describe("restoreQuestion in a handed-over month", () => {
  it("asks nothing when there is nothing to warn about and the month is open", () => {
    expect(restoreQuestion(restored, [])).toBeNull();
    expect(restoreQuestion(restored, [], null)).toBeNull();
  });

  it("asks with just the warning where it used to ask nothing", () => {
    expect(restoreQuestion(restored, [], NOVEMBER)).toEqual({
      title: "Eintrag wiederherstellen?",
      description: NOTE,
    });
  });

  it("adds the warning after the signature text of a signed entry", () => {
    expect(
      restoreQuestion({ ...restored, signed: true }, [], NOVEMBER),
    ).toEqual({
      title: "Eintrag wiederherstellen?",
      description: `Die Unterschrift wird dabei entfernt. Der Eintrag wird erst wieder abgerechnet, wenn Sam Muster ihn in der App neu bestätigt hat.\n\n${NOTE}`,
    });
  });

  it("adds the warning last when versions are withdrawn", () => {
    const question = restoreQuestion(restored, [correction], NOVEMBER)!;
    expect(question.title).toBe("Eintrag wiederherstellen?");
    expect(question.description.endsWith(`\n\n${NOTE}`)).toBe(true);
    expect(question.description).toContain("wird zurückgenommen.");
    expect(restoreQuestion(restored, [correction])!.description).not.toContain(
      "übergeben",
    );
  });

  it("names the month and year as the app writes them elsewhere", () => {
    expect(
      restoreQuestion(restored, [], { year: 2027, month: 3 })!.description,
    ).toContain("Der März 2027 ist bereits an die Lehrkraft übergeben.");
  });
});
