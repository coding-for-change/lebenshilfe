// lint-as: src/features/invitations/index.ts
// expect: boundaries/dependencies
// message: A feature index.ts is also loaded in the browser
// The mailer holds the SMTP and Resend credentials; the mail templates
// render on the server only.
export { sendMail } from "@/lib/mail";
export { renderEmail } from "@/lib/email/render";
