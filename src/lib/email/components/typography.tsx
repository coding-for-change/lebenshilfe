import "server-only";

import type { CSSProperties } from "react";
import { setting } from "@/lib/settings";

export const emailHeading: CSSProperties = {
  fontSize: "26px",
  fontWeight: 600,
  color: "#000000",
  letterSpacing: "-0.015em",
  margin: "0 0 20px",
  lineHeight: "32px",
};

export const emailParagraph: CSSProperties = {
  fontSize: "16px",
  lineHeight: "26px",
  color: "#262626",
  margin: "0 0 16px",
};

export const emailCtaWrap: CSSProperties = {
  margin: "28px 0",
};

export const emailMeta: CSSProperties = {
  fontSize: "13px",
  lineHeight: "20px",
  color: "#737373",
  margin: "16px 0 4px",
};

// emailLink() and emailCallout() are functions, not constants: their colours
// are instance settings, read when the mail is rendered.
export function emailLink(): CSSProperties {
  return {
    fontSize: "13px",
    lineHeight: "20px",
    color: setting("branding.farbe.primaer"),
    wordBreak: "break-all",
    margin: "0 0 16px",
  };
}

export function emailCallout(): CSSProperties {
  return {
    fontSize: "13px",
    lineHeight: "20px",
    color: setting("branding.farbe.akzent"),
    margin: "16px 0 4px",
    fontWeight: 500,
  };
}
