// lint-as: src/lib/utils.ts
// errors: 3
export const dateFormatter = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
export const defaultFormatter = new Intl.DateTimeFormat();
export const calledFormatter = Intl.DateTimeFormat("de-DE");
