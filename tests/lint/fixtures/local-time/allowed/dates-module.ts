// lint-as: src/lib/dates.ts
// The helpers themselves need no exception either.
export const BERLIN_TIME_ZONE = "Europe/Berlin";

const berlinHourFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BERLIN_TIME_ZONE,
  hour: "numeric",
  hourCycle: "h23",
});

export function hourInBerlin(now: Date = new Date()): number {
  return Number(
    berlinHourFormat.formatToParts(now).find((p) => p.type === "hour")?.value,
  );
}
