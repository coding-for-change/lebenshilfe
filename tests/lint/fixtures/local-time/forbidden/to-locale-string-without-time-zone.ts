// lint-as: src/features/users/components/some-table.tsx
// errors: 4
export function labels(date: Date, count: number) {
  return [
    date.toLocaleDateString("de-DE"),
    date.toLocaleTimeString(),
    date.toLocaleString("de-DE", { month: "short" }),
    // Numbers too: the rule cannot tell them apart; use Intl.NumberFormat.
    count.toLocaleString("de-DE"),
  ];
}
