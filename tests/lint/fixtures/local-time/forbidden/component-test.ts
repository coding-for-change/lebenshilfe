// lint-as: src/features/timesheet/components/some-view.test.tsx
// errors: 1
// Tests in src/ too: a test that depends on the runner's time zone passes on a
// developer's laptop and fails on CI (UTC), or the other way round.
export const today = () => new Date().getDate();
