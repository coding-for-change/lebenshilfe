import { HealthCheckFacade } from "@/features/health-check/facade";

// GET /api/health, for the container healthcheck: 200 "ok" when the database
// answers a trivial query in time, 503 "error" otherwise (HEAD works too:
// Next.js answers it with GET, without the body). No login: the route reads
// no session (src/proxy.ts, which only sets the CSP, doesn't run on /api
// either), and only Better Auth's own endpoints under /api/auth are rate
// limited. The answer says nothing else, no error text, version or
// timing; a failure goes to the server log by error name and code only.

// Every request asks the database anew: never prerendered at build time, and
// never cached on the way.
export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "text/plain; charset=utf-8",
};

export async function GET() {
  const healthy = await HealthCheckFacade.isDatabaseReachable();
  return new Response(healthy ? "ok" : "error", {
    status: healthy ? 200 : 503,
    headers: HEADERS,
  });
}
