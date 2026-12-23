import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma";
import {
  getSession,
  hasPendingTwoFactor,
  requireAdmin,
  requireAuth,
  requireOwner,
} from "./auth-guards";

// The real guards. tests/setup.ts replaces them for every other test (map A1),
// so this file brings them back and mocks what they read instead: the session
// from better-auth, the request headers and cookies, and Next's redirect().

vi.unmock("@/lib/auth-guards");

const mocks = vi.hoisted(() => {
  // redirect() never returns: Next.js throws to end the render or the action.
  class Redirect extends Error {
    constructor(readonly url: string) {
      super(`redirect to ${url}`);
    }
  }
  return {
    Redirect,
    getSession: vi.fn(),
    // In production better-auth puts a __Secure- prefix in front of its
    // cookie names; the guard must ask better-auth for the name.
    createAuthCookie: vi.fn((name: string) => ({
      name: `__Secure-better-auth.${name}`,
      attributes: {},
    })),
    requestHeaders: new Headers({ cookie: "better-auth.session_token=abc" }),
    cookieNames: new Set<string>(),
  };
});

vi.mock("./auth", () => ({
  auth: {
    api: { getSession: mocks.getSession },
    $context: Promise.resolve({ createAuthCookie: mocks.createAuthCookie }),
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => mocks.requestHeaders,
  cookies: async () => ({
    has: (name: string) => mocks.cookieNames.has(name),
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string): never => {
    throw new mocks.Redirect(url);
  },
}));

type Guard = () => Promise<unknown>;

/**
 * Signs in a user. With 2FA, the backup codes count as confirmed unless
 * `codesConfirmed` is false.
 */
function signedIn(
  role: Role | string | null,
  twoFactorEnabled: boolean,
  { codesConfirmed = twoFactorEnabled } = {},
) {
  const user = {
    id: "user-1",
    name: "Test Person",
    email: "person@example.test",
    role,
    twoFactorEnabled,
    twoFactorBackupCodesConfirmedAt: codesConfirmed
      ? new Date("2026-12-23T10:00:00.000Z")
      : null,
  };
  mocks.getSession.mockResolvedValue({ session: { id: "s-1" }, user });
  return user;
}

/** Where a guard sent the caller: the path and the ?error= text. */
async function redirectOf(guard: Guard) {
  const error = await guard().then(
    () => expect.fail("expected a redirect"),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(mocks.Redirect);
  const url = new URL(
    (error as InstanceType<typeof mocks.Redirect>).url,
    "http://app.test",
  );
  return { path: url.pathname, error: url.searchParams.get("error") };
}

const LOGIN = (error: string) => ({ path: "/login", error });
const TWO_FACTOR_SETUP = { path: "/2fa/setup", error: null };

describe("auth guards", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.cookieNames.clear();
  });

  it("reads the session with the request's headers", async () => {
    const user = signedIn(Role.ADMIN, true);
    expect(await getSession()).toMatchObject({ user });
    expect(mocks.getSession).toHaveBeenCalledWith({
      headers: mocks.requestHeaders,
    });
  });

  it.each<[string, Guard]>([
    ["requireAuth", requireAuth],
    ["requireAdmin", requireAdmin],
    ["requireOwner", requireOwner],
  ])("%s sends a caller without a session to the login", async (_, guard) => {
    mocks.getSession.mockResolvedValue(null);
    expect(await redirectOf(guard)).toEqual(LOGIN("Bitte melden Sie sich an."));
  });

  it("requireAuth lets any signed-in person through, without asking for 2FA", async () => {
    const user = signedIn(Role.SCHOOL_ASSISTANT, false);
    expect(await requireAuth()).toEqual(user);
  });

  it.each([Role.SCHOOL_ASSISTANT, null, "admin"])(
    "requireAdmin refuses the role %s before it looks at 2FA",
    async (role) => {
      signedIn(role, false);
      expect(await redirectOf(requireAdmin)).toEqual(
        LOGIN("Admin-Rechte erforderlich."),
      );
    },
  );

  it.each([Role.ADMIN, Role.OWNER])(
    "requireAdmin sends a %s without 2FA to the 2FA set-up",
    async (role) => {
      signedIn(role, false);
      expect(await redirectOf(requireAdmin)).toEqual(TWO_FACTOR_SETUP);
    },
  );

  // The set-up is finished only once the backup codes are confirmed as
  // saved (decided 2026-12-23): until then the set-up shows them again.
  it.each([Role.ADMIN, Role.OWNER])(
    "requireAdmin sends a %s with 2FA whose backup codes are not confirmed to the 2FA set-up",
    async (role) => {
      signedIn(role, true, { codesConfirmed: false });
      expect(await redirectOf(requireAdmin)).toEqual(TWO_FACTOR_SETUP);
    },
  );

  it("requireAdmin and requireOwner don't take confirmed codes for 2FA", async () => {
    signedIn(Role.OWNER, false, { codesConfirmed: true });
    expect(await redirectOf(requireAdmin)).toEqual(TWO_FACTOR_SETUP);
    expect(await redirectOf(requireOwner)).toEqual(TWO_FACTOR_SETUP);
  });

  it.each([Role.ADMIN, Role.OWNER])(
    "requireAdmin returns a %s with 2FA",
    async (role) => {
      const user = signedIn(role, true);
      expect(await requireAdmin()).toEqual(user);
    },
  );

  it.each([Role.SCHOOL_ASSISTANT, Role.ADMIN])(
    "requireOwner refuses a %s, even one with 2FA",
    async (role) => {
      signedIn(role, true);
      expect(await redirectOf(requireOwner)).toEqual(
        LOGIN("Hauptadmin-Rechte erforderlich."),
      );
    },
  );

  it("requireOwner sends a Hauptadmin without 2FA, or with codes not confirmed, to the set-up and returns one with 2FA", async () => {
    signedIn(Role.OWNER, false);
    expect(await redirectOf(requireOwner)).toEqual(TWO_FACTOR_SETUP);
    signedIn(Role.OWNER, true, { codesConfirmed: false });
    expect(await redirectOf(requireOwner)).toEqual(TWO_FACTOR_SETUP);

    const user = signedIn(Role.OWNER, true);
    expect(await requireOwner()).toEqual(user);
  });

  it("hasPendingTwoFactor looks for the 2FA cookie under the name better-auth derives", async () => {
    expect(await hasPendingTwoFactor()).toBe(false);

    // The bare name is not the cookie better-auth sets here.
    mocks.cookieNames.add("better-auth.two_factor");
    expect(await hasPendingTwoFactor()).toBe(false);

    mocks.cookieNames.add("__Secure-better-auth.two_factor");
    expect(await hasPendingTwoFactor()).toBe(true);
    expect(mocks.createAuthCookie).toHaveBeenCalledWith("two_factor");
  });
});
