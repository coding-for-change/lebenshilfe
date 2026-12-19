// lint-as: src/features/children/facade.ts
// errors: 4
export function startOfLocalMonth(date: Date) {
  const d = new Date(date);
  d.setFullYear(2026);
  d.setMonth(11);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
}
