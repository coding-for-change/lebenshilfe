// A user as the tests see it; createUser() in tests/db/helpers.ts returns one.
// (The auth-guard mock that signs it in with actAs() comes with the audit log
// tests, #380.)
export type TestUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  twoFactorEnabled: boolean;
};
