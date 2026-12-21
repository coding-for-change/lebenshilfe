import type { NextConfig } from "next";

const appUrl = process.env.NEXT_PUBLIC_APP_URL;
const localOrigins = appUrl ? [new URL(appUrl).hostname] : [];

// The Content-Security-Policy is set in src/proxy.ts, not here: it carries a
// per-request nonce for scripts (see that file), which static config cannot do.
const securityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(self), payment=(), usb=(), browsing-topics=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  // The Kostenträger export reads its PDF fonts from disk when it runs
  // (src/features/kostentraeger-export/render/pdf.ts). Named here, so the
  // standalone build keeps them whatever the tracer finds on its own. The key
  // matches every route whose path contains "/admin", where the export is.
  outputFileTracingIncludes: {
    "/admin": ["./src/features/kostentraeger-export/render/fonts/*.ttf"],
  },
  poweredByHeader: false,
  ...(localOrigins.length > 0 && { allowedDevOrigins: localOrigins }),
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // Token pages: send no Referer at all so the ?token= can't leak.
      {
        source: "/reset-password",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        source: "/onboard",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};

export default nextConfig;
