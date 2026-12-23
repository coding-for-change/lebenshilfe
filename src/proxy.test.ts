import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "./proxy";

// The proxy sets a per-request script nonce in the Content-Security-Policy,
// for the browser (response header) and for the page render (request
// headers, which Next.js passes on as x-middleware-request-*).

function render(path = "/admin") {
  const response = proxy(new NextRequest(`http://localhost:3000${path}`));
  const csp = response.headers.get("content-security-policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  return { response, csp, nonce };
}

describe("proxy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("puts the same nonce in the CSP for the browser and the page render", () => {
    const { response, csp, nonce } = render();

    expect(nonce).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(csp).toContain(
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    );
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(
      response.headers.get("x-middleware-request-content-security-policy"),
    ).toBe(csp);
  });

  it("gives every request its own nonce", () => {
    const nonces = new Set(Array.from({ length: 5 }, () => render().nonce));
    expect(nonces.size).toBe(5);
  });

  it("allows eval only in development, and upgrades insecure requests everywhere else", () => {
    vi.stubEnv("NODE_ENV", "production");
    const production = render().csp;
    expect(production).not.toContain("'unsafe-eval'");
    expect(production).toContain("upgrade-insecure-requests");

    vi.stubEnv("NODE_ENV", "development");
    const development = render().csp;
    expect(development).toContain("'unsafe-eval'");
    expect(development).not.toContain("upgrade-insecure-requests");
  });

  it("runs on pages, not on the API, static files or prefetches", () => {
    const runsOn = (url: string, headers?: Record<string, string>) =>
      unstable_doesMiddlewareMatch({ config, url, headers });

    expect(runsOn("/")).toBe(true);
    expect(runsOn("/admin/children")).toBe(true);
    expect(runsOn("/onboard?token=abc")).toBe(true);
    expect(runsOn("/api/auth/get-session")).toBe(false);
    // The container healthcheck asks it without a login.
    expect(runsOn("/api/health")).toBe(false);
    expect(runsOn("/_next/static/chunks/main.js")).toBe(false);
    expect(runsOn("/logo.png")).toBe(false);
    expect(runsOn("/admin", { "next-router-prefetch": "1" })).toBe(false);
    expect(runsOn("/admin", { purpose: "prefetch" })).toBe(false);
  });
});
