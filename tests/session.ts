// The signed-in user the mocked auth guards (tests/setup.ts) return.
export type TestUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  twoFactorEnabled: boolean;
  /** When the user confirmed that they saved their 2FA backup codes. */
  twoFactorBackupCodesConfirmedAt?: Date | null;
};

export const testSession: { user: TestUser | null } = { user: null };

export function actAs(user: TestUser | null) {
  testSession.user = user;
}
