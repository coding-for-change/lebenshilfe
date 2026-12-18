import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import eslintConfigPrettier from "eslint-config-prettier";
import boundariesPlugin from "eslint-plugin-boundaries";

// Dates must not depend on the device's time zone: the app is used in Germany,
// but a device may be set to any zone, and the server runs in UTC. Calendar
// dates are UTC midnight, read and formatted in UTC; "now" and points in time
// are read by the Berlin clock. Each message names the helper to use instead.
const CALENDAR_DATE_HINT =
  "A calendar date is UTC midnight: use the UTC methods (getUTCDate, setUTCDate …) or parseIsoDate, weekdayIndex, isWeekend, addDays from src/lib/dates.ts.";
const NOW_HINT =
  "For now or a point in time use todayBerlinUtcMidnight, todayIsoBerlin, isoDateInBerlin, currentMonthInBerlin or hourInBerlin from src/lib/dates.ts.";
const FORMAT_HINT =
  'Pass timeZone: "UTC" for a calendar date or BERLIN_TIME_ZONE (src/lib/dates.ts) for a point in time, or use formatDate (calendar date) or formatDateInBerlin (point in time) from src/lib/utils.ts. For numbers use Intl.NumberFormat.';
// The call passes an object literal that sets timeZone. (esquery cannot chain
// child selectors inside :has, so this does not insist that the object is
// itself an argument.)
const WITH_TIME_ZONE = ":has(ObjectExpression > Property[key.name='timeZone'])";
const localTimeRules = [
  {
    selector:
      "MemberExpression[property.name=/^(get|set)(FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)$|^getTimezoneOffset$/]",
    message: `This reads or sets the date in the device's time zone. ${CALENDAR_DATE_HINT} ${NOW_HINT}`,
  },
  {
    selector: "MemberExpression[property.name=/^to(Date|Time)String$/]",
    message: `This shows the date in the device's time zone. ${FORMAT_HINT}`,
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length>1]",
    message: `new Date(year, month, …) is local time on the device. Use new Date(Date.UTC(year, month, …)) or parseIsoDate from src/lib/dates.ts.`,
  },
  {
    selector:
      "NewExpression[callee.name='Date'] > TemplateLiteral > TemplateElement[tail=true][value.raw=/T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?$/]",
    message: `A date-time without a zone is read in the device's time zone. Use parseIsoDate from src/lib/dates.ts for a calendar date, or end the time with Z.`,
  },
  {
    selector:
      "NewExpression[callee.name='Date'] > Literal[value=/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?$/]",
    message: `A date-time without a zone is read in the device's time zone. Use parseIsoDate from src/lib/dates.ts for a calendar date, or end the time with Z.`,
  },
  {
    selector: `:matches(NewExpression, CallExpression)[callee.object.name='Intl'][callee.property.name='DateTimeFormat']:not(${WITH_TIME_ZONE})`,
    message: `Intl.DateTimeFormat without a timeZone formats in the device's time zone. ${FORMAT_HINT}`,
  },
  {
    selector: `CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]:not(${WITH_TIME_ZONE})`,
    message: `toLocale…String without a timeZone formats in the device's time zone. ${FORMAT_HINT}`,
  },
  {
    selector: "ImportDeclaration[source.value=/^date-fns/]",
    message: `date-fns computes in the device's time zone. Use the helpers in src/lib/dates.ts.`,
  },
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/generated/**",
    "Design-Reference/**",
    // Coverage report (npm run test:coverage).
    "coverage/**",
    // Lint fixtures: tests/lint/*.test.ts lints them as if they were in src/.
    "tests/lint/fixtures/**",
  ]),
  eslintConfigPrettier,
  {
    plugins: {
      boundaries: boundariesPlugin,
    },
    settings: {
      "boundaries/elements": [
        { type: "app", pattern: "src/app/**/*" },
        { type: "use-cases", pattern: "src/use-cases/**/*" },
        { type: "feature-facade", pattern: "src/features/*/facade.ts" },
        { type: "feature-internal", pattern: "src/features/*/services/**/*" },
        { type: "shared", pattern: "src/components/ui/**/*" },
      ],
    },
    rules: {
      "@typescript-eslint/no-unused-vars": "error",
      "boundaries/dependencies": [
        2, // Error
        {
          default: "disallow",
          rules: [
            {
              from: { type: "app" },
              allow: [
                { to: { type: "use-cases" } },
                { to: { type: "feature-facade" } },
                { to: { type: "shared" } },
              ],
            },
            {
              from: { type: "use-cases" },
              allow: [{ to: { type: "feature-facade" } }],
            },
            {
              from: { type: "feature-facade" },
              allow: [{ to: { type: "feature-internal" } }],
            },
            {
              from: { type: "feature-internal" },
              allow: [{ to: { type: "shared" } }],
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "no-restricted-syntax": ["error", ...localTimeRules] },
  },
  {
    // The children's week calendar still builds its days in the device's
    // local time. The fix for its summer/winter-time bug (issue #398) moves it
    // to Berlin dates; remove this exception with that fix.
    files: [
      "src/features/children/components/calendar/week-utils.ts",
      "src/features/children/components/calendar/week-calendar.tsx",
      "src/features/children/components/calendar/calendar-mobile-view.tsx",
    ],
    rules: { "no-restricted-syntax": "off" },
  },
]);

export default eslintConfig;
