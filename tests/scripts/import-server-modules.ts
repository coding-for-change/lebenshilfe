// Loaded through tsx by tests/scripts/tsconfig-scripts.test.ts. Imports the
// server-only modules that the seed scripts use, the way scripts/seed.ts does,
// and renders a mail, which needs React's normal (not the react-server) build.
// A mail reads instance settings (setting()), so the probe loads the test
// values first, as a script that sends mail would.
import { createElement } from "react";
import { auth } from "../../src/lib/auth";
import { renderEmail } from "../../src/lib/email/render";
import { ResetPasswordEmail } from "../../src/lib/email/templates/reset-password-email";
import { prisma } from "../../src/lib/prisma";
import { applySettings } from "../../src/lib/settings";
import testValues from "../../scripts/seed-test.json";

applySettings(
  Object.entries(testValues).map(([key, value]) => ({
    key,
    value: String(value),
  })),
);

renderEmail(
  createElement(ResetPasswordEmail, { resetUrl: "https://example.test/reset" }),
).then(({ text }) => {
  console.log(
    JSON.stringify({
      auth: typeof auth.api.signUpEmail,
      prisma: typeof prisma.user.findMany,
      mailRendered: text.includes("https://example.test/reset"),
    }),
  );
});
