import "server-only";

import type { CSSProperties } from "react";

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

export const emailLink: CSSProperties = {
  fontSize: "13px",
  lineHeight: "20px",
  color: "#0069B4",
  wordBreak: "break-all",
  margin: "0 0 16px",
};

export const emailCallout: CSSProperties = {
  fontSize: "13px",
  lineHeight: "20px",
  color: "#E8540F",
  margin: "16px 0 4px",
  fontWeight: 500,
};
