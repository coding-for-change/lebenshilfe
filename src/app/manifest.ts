import type { MetadataRoute } from "next";
import { setting } from "@/lib/settings";

// Web App Manifest — drives the "Add to Home screen" / installed-PWA experience
// on Android (Chrome) and other browsers. iOS home-screen icons come from the
// `apple-icon.png` file convention + the `appleWebApp` metadata in layout.tsx.
// Rendered per request, not once at build time: the names and colours are
// instance settings, loaded when the server starts.
export const dynamic = "force-dynamic";

export default function manifest(): MetadataRoute.Manifest {
  const name = setting("branding.name");
  const themeColor = setting("branding.themeFarbe");
  return {
    name,
    short_name: setting("branding.kurzname"),
    description: setting("branding.beschreibung") ?? `${name} Portal`,
    lang: "de",
    start_url: "/",
    display: "standalone",
    background_color: themeColor,
    theme_color: themeColor,
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        // Full-bleed icon with a safe zone so Android can apply its own
        // adaptive mask (circle, squircle, …) without clipping the logo.
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
