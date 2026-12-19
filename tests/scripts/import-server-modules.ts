// Loaded through tsx by tests/scripts/tsconfig-scripts.test.ts. Imports the
// server-only modules that the seed scripts use, the way scripts/seed.ts does,
// and renders a mail, which needs React's normal (not the react-server) build.
import { createElement } from "react";
import { auth } from "../../src/lib/auth";
import { renderEmail } from "../../src/lib/email/render";
import { ResetPasswordEmail } from "../../src/lib/email/templates/reset-password-email";
import { prisma } from "../../src/lib/prisma";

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
