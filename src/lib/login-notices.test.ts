import { describe, expect, it } from "vitest";
import { LOGIN_NOTICE, loginNoticeText } from "./login-notices";

// The login page shows a hint picked by `?notice=`. The URL may only pick one
// of the fixed texts, never put its own text on the page.

describe("loginNoticeText", () => {
  it("gives the text for an accepted invitation, the notice the invitation link sends people to", () => {
    expect(LOGIN_NOTICE.INVITATION_ACCEPTED).toBe("einladung-angenommen");
    expect(loginNoticeText("einladung-angenommen")).toBe(
      "Sie haben Ihre Einladung bereits angenommen. Melden Sie sich mit Ihrer E-Mail-Adresse und Ihrem Passwort an.",
    );
  });

  it.each([
    ["an unknown key", "Ihr Konto wurde gesperrt"],
    ["a key in other letter case", "Einladung-Angenommen"],
    ["an empty key", ""],
  ])("shows nothing for %s", (_, key) => {
    expect(loginNoticeText(key)).toBeUndefined();
  });

  it.each([
    ["no notice", undefined],
    ["a repeated ?notice=, which arrives as a list", ["einladung-angenommen"]],
    ["a number", 1],
  ])("shows nothing for %s", (_, key) => {
    expect(loginNoticeText(key)).toBeUndefined();
  });
});
