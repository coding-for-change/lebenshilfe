import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isServerActionNotFoundError,
  reloadForNewDeployment,
} from "./deployment-skew";

// A .tsx test so that it runs in jsdom (see vitest.config.mts): the reload
// needs window, location and sessionStorage. jsdom's location.reload cannot
// be spied on, so each test puts a location with a mocked reload in its place.

const GUARD_KEY = "deploy-skew-reloaded-at";
const NOW = new Date("2026-12-01T08:00:00.000Z").getTime();

describe("isServerActionNotFoundError", () => {
  it("recognises Next's error by its code, whatever the message says", () => {
    const error = Object.assign(
      new Error("An error occurred in the Server Components render."),
      { __NEXT_ERROR_CODE: "E715" },
    );

    expect(isServerActionNotFoundError(error)).toBe(true);
  });

  it.each([
    'Server Action "7f3a" was not found on the server. Read more: https://nextjs.org/docs/messages/failed-to-find-server-action',
    'Failed to find Server Action "7f3a". This request might be from an older or newer deployment.',
    "SERVER ACTION 7F3A WAS NOT FOUND ON THE SERVER",
  ])("recognises it by its message: %s", (message) => {
    expect(isServerActionNotFoundError(new Error(message))).toBe(true);
    expect(isServerActionNotFoundError({ message })).toBe(true);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["the message as a bare string", "was not found on the server"],
    ["a number", 715],
    ["another error", new Error("fetch failed")],
    ["another Next error code", { __NEXT_ERROR_CODE: "E714" }],
    ["a message that is not text", { message: 42 }],
  ])("is false for %s", (_, value) => {
    expect(isServerActionNotFoundError(value)).toBe(false);
  });
});

describe("reloadForNewDeployment", () => {
  const reload = vi.fn();

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal("location", { ...window.location, reload });
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    reload.mockClear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("reloads the page and remembers when", () => {
    reloadForNewDeployment();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(GUARD_KEY)).toBe(String(NOW));
  });

  it("does not reload again within ten seconds, so a lasting error cannot loop", () => {
    reloadForNewDeployment();
    vi.setSystemTime(NOW + 9_999);
    reloadForNewDeployment();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(GUARD_KEY)).toBe(String(NOW));
  });

  it("reloads again once ten seconds have passed", () => {
    reloadForNewDeployment();
    vi.setSystemTime(NOW + 10_000);
    reloadForNewDeployment();

    expect(reload).toHaveBeenCalledTimes(2);
    expect(window.sessionStorage.getItem(GUARD_KEY)).toBe(String(NOW + 10_000));
  });

  it("reloads when the remembered time cannot be read as a time", () => {
    window.sessionStorage.setItem(GUARD_KEY, "not-a-time");

    reloadForNewDeployment();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("still reloads when sessionStorage throws, as in some private modes", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    });

    reloadForNewDeployment();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(["development", "test"])(
    "never reloads with NODE_ENV=%s, to leave next dev alone",
    (nodeEnv) => {
      vi.stubEnv("NODE_ENV", nodeEnv);

      reloadForNewDeployment();

      expect(reload).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem(GUARD_KEY)).toBeNull();
    },
  );

  it("does nothing on the server, where there is no window", () => {
    vi.stubGlobal("window", undefined);

    reloadForNewDeployment();

    expect(reload).not.toHaveBeenCalled();
  });
});
