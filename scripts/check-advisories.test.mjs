import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ACCEPTANCE_WARN_DAYS,
  ACCEPTANCES,
  acceptancesOf,
  addedVersions,
  AUDIT_ARGS,
  auditIn,
  checkAcceptances,
  checkDeadlines,
  CheckError,
  classify,
  counted,
  DEADLINES,
  fetchAdvisory,
  findingKey,
  findingsOf,
  formatTime,
  hasLeaf,
  inTemporaryFolder,
  isAccepted,
  judgeFindings,
  judgeObsoleteOverride,
  main,
  obsoleteAcceptances,
  overrideLeaves,
  packageOfKey,
  packagesOf,
  publishedOf,
  realWorld,
  releaseTime,
  RESOLVE_ARGS,
  resolveIn,
  runNpm,
  SELF,
  stillNeeded,
  summaryOf,
  withoutOverride,
} from "./check-advisories.mjs";
import { utcDay } from "./check-dependency-policy.mjs";

// Made-up advisories: the ids have GHSA's shape, nothing more.
const A = "GHSA-aaaa-aaaa-aaaa";
const B = "GHSA-bbbb-bbbb-bbbb";
const C = "GHSA-cccc-cccc-cccc";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-15T12:00:00Z");
const TODAY = utcDay(NOW);
/** The point in time `days` (fractions too) before NOW. */
const ago = (days) => new Date(NOW.getTime() - days * DAY);
/** The day `days` after TODAY, as YYYY-MM-DD. */
const day = (days) =>
  new Date(TODAY.getTime() + days * DAY).toISOString().slice(0, 10);

/** One advisory of an npm audit report's `via`. */
const advisory = (name, id, severity = "high") => ({
  source: 1,
  name,
  dependency: name,
  title: "Made-up advisory",
  url: `https://github.com/advisories/${id}`,
  severity,
  range: "<2.0.0",
});
/** An `npm audit --json` report with the vulnerabilities `{ name: via[] }`. */
const report = (vulnerabilities = {}) => ({
  auditReportVersion: 2,
  vulnerabilities: Object.fromEntries(
    Object.entries(vulnerabilities).map(([name, via]) => [
      name,
      { name, severity: "high", isDirect: false, via, effects: [] },
    ]),
  ),
  metadata: {},
});
/** Findings (findingsOf()) from [package, id, severity] triples. */
const findings = (...triples) => {
  const vulnerabilities = {};
  for (const [name, id, severity] of triples) {
    (vulnerabilities[name] ??= []).push(advisory(name, id, severity));
  }
  return findingsOf(report(vulnerabilities));
};
/** A valid acceptance of `pkg`, approved `approved` days ago for `days` days. */
const acceptance = (pkg, { approved = 10, days = 60, ...rest } = {}) => ({
  package: pkg,
  reason: "Only the build uses it, never with input from users.",
  approvedBy: "@alretum",
  approvedOn: day(-approved),
  expires: day(-approved + days),
  ...rest,
});

describe("findingsOf", () => {
  it("lists each advisory once per package it is about, at its highest severity", () => {
    const found = findingsOf(
      report({
        lib: [advisory("lib", A, "moderate"), advisory("lib", A, "high")],
        other: [advisory("other", A, "critical"), advisory("other", B, "low")],
        // Flagged only for depending on lib: nothing of its own.
        parent: ["lib"],
      }),
    );
    expect([...found.entries()]).toEqual([
      [findingKey("lib", A), { package: "lib", id: A, severity: "high" }],
      [
        findingKey("other", A),
        { package: "other", id: A, severity: "critical" },
      ],
      [findingKey("other", B), { package: "other", id: B, severity: "low" }],
    ]);
    expect(findingsOf(report()).size).toBe(0);
  });

  it("keeps the highest severity when a lower one comes later", () => {
    const found = findingsOf(
      report({
        lib: [advisory("lib", A, "critical"), advisory("lib", A, "low")],
      }),
    );
    expect(found.get(findingKey("lib", A)).severity).toBe("critical");
  });

  it.each([
    [
      "npm failed",
      {
        error: {
          code: "ENOLOCK",
          summary: "This command requires a lockfile.",
        },
      },
      "npm audit failed: This command requires a lockfile.",
    ],
    [
      "npm failed, with a code only",
      { error: { code: "EAUDITNOPJSON" } },
      "npm audit failed: EAUDITNOPJSON",
    ],
    [
      "npm failed, with neither",
      { error: { detail: "x" } },
      'npm audit failed: {"detail":"x"}',
    ],
    [
      "another report version",
      { auditReportVersion: 1, advisories: {} },
      "npm audit gave no report this check can read (auditReportVersion 2 with vulnerabilities).",
    ],
    [
      "no vulnerabilities",
      { auditReportVersion: 2, vulnerabilities: null },
      "npm audit gave no report this check can read (auditReportVersion 2 with vulnerabilities).",
    ],
    [
      "no report",
      null,
      "npm audit gave no report this check can read (auditReportVersion 2 with vulnerabilities).",
    ],
    [
      "an advisory without a GHSA id",
      report({
        lib: [{ ...advisory("lib", A), url: "https://npmjs.com/advisories/1" }],
      }),
      'npm audit lists an advisory without a package or a GHSA id ("https://npmjs.com/advisories/1"), so this check cannot date or accept it.',
    ],
    [
      "an advisory without a url",
      report({ lib: [{ ...advisory("lib", A), url: undefined }] }),
      "npm audit lists an advisory without a package or a GHSA id (1), so this check cannot date or accept it.",
    ],
    [
      "an advisory without a package",
      report({ lib: [{ ...advisory("lib", A), name: undefined }] }),
      `npm audit lists an advisory without a package or a GHSA id ("https://github.com/advisories/${A}"), so this check cannot date or accept it.`,
    ],
    [
      "an unknown severity",
      report({ lib: [advisory("lib", A, "severe")] }),
      `npm audit gives ${A} on lib the unknown severity "severe".`,
    ],
  ])("fails closed on %s", (_, input, message) => {
    expect(() => findingsOf(input)).toThrow(new CheckError(message));
  });
});

describe("counted", () => {
  it("keeps high and critical findings, sorted by package and id", () => {
    const found = findings(
      ["zed", B, "critical"],
      ["lib", B, "high"],
      ["lib", A, "high"],
      ["low", C, "low"],
      ["mod", C, "moderate"],
      ["info", C, "info"],
    );
    expect(counted(found).map(({ package: p, id }) => `${p} ${id}`)).toEqual([
      `lib ${A}`,
      `lib ${B}`,
      `zed ${B}`,
    ]);
    // With another model, its severities.
    expect(
      counted(found, { grace: { moderate: 30 } }).map(({ package: p }) => p),
    ).toEqual(["mod"]);
  });
});

describe("publishedOf", () => {
  it("is the publication, or the review when that came later", () => {
    expect(
      publishedOf({ published_at: "2026-06-01T10:00:00Z" }).toISOString(),
    ).toBe("2026-06-01T10:00:00.000Z");
    expect(
      publishedOf({
        published_at: "2026-06-01T10:00:00Z",
        github_reviewed_at: "2026-06-03T08:00:00Z",
      }).toISOString(),
    ).toBe("2026-06-03T08:00:00.000Z");
    expect(
      publishedOf({
        published_at: "2026-06-01T10:00:00Z",
        github_reviewed_at: "2026-05-30T08:00:00Z",
      }).toISOString(),
    ).toBe("2026-06-01T10:00:00.000Z");
    expect(
      publishedOf({
        published_at: "2026-06-01T10:00:00Z",
        github_reviewed_at: null,
      }).toISOString(),
    ).toBe("2026-06-01T10:00:00.000Z");
  });

  it.each([
    [{ ghsa_id: A }, A],
    [{ ghsa_id: A, published_at: "soon" }, A],
    [{ ghsa_id: A, published_at: "2026-06-01", github_reviewed_at: "x" }, A],
    [null, "an advisory"],
  ])("fails closed without a readable date: %j", (answer, name) => {
    expect(() => publishedOf(answer)).toThrow(
      new CheckError(
        `GitHub's advisory database gives ${name} no publication date this check can read.`,
      ),
    );
  });

  it("formats a point in time to the minute, in UTC", () => {
    expect(formatTime(new Date("2026-06-01T10:05:59Z"))).toBe(
      "2026-06-01 10:05 UTC",
    );
  });
});

describe("acceptances", () => {
  const where = (id) => `${ACCEPTANCES}: "${id}"`;
  const check = (entries) => checkAcceptances(entries, TODAY);

  it("reads the file's advisories, and none without the file", () => {
    expect(acceptancesOf(null)).toEqual({});
    expect(acceptancesOf('{ "$comment": "x" }')).toEqual({});
    expect(acceptancesOf("null")).toEqual({});
    expect(acceptancesOf(`{ "advisories": { "${A}": {} } }`)).toEqual({
      [A]: {},
    });
    expect(() => acceptancesOf('{ "advisories": [] }')).toThrow(
      new CheckError(`${ACCEPTANCES}: "advisories" must be an object.`),
    );
    expect(() => acceptancesOf('{ "advisories": "x" }')).toThrow(CheckError);
    expect(() => acceptancesOf("{ nope")).toThrow(
      /^\.github\/accepted-advisories\.json is not valid JSON \(/,
    );
  });

  it("accepts a well-formed entry until the end of the day it expires", () => {
    const entries = {
      [A]: acceptance("lib"),
      [B]: acceptance("x", { packages: undefined }),
      [C]: {
        ...acceptance(undefined, { approved: 90, days: 90 }),
        package: undefined,
        packages: ["a", "@scope/b"],
      },
    };
    delete entries[B].packages;
    delete entries[C].package;
    const result = check(entries);
    expect(result.problems).toEqual([]);
    expect([...result.valid]).toEqual([A, B, C]);
    // C expires today: valid, with a warning.
    expect(result.warnings).toEqual([
      `${where(C)} expires on ${day(0)} (today); after that the advisory fails like any other. Fix it, or ask the developer to renew the acceptance.`,
    ]);
  });

  it("warns within the last days before it expires, and not before", () => {
    const warned = (days) =>
      check({ [A]: acceptance("lib", { approved: 0, days }) });
    expect(warned(1).warnings).toEqual([
      `${where(A)} expires on ${day(1)} (in 1 day); after that the advisory fails like any other. Fix it, or ask the developer to renew the acceptance.`,
    ]);
    expect(warned(ACCEPTANCE_WARN_DAYS).warnings[0]).toContain(
      `(in ${ACCEPTANCE_WARN_DAYS} days)`,
    );
    expect(warned(ACCEPTANCE_WARN_DAYS + 1).warnings).toEqual([]);
  });

  it("fails an expired entry, from the day after it expires", () => {
    const result = check({
      [A]: acceptance("lib", { approved: 61, days: 60 }),
    });
    expect(result.problems).toEqual([
      `${where(A)} expired on ${day(-1)}: fix the advisory (upgrade, replace or remove the package), or ask the developer to renew the acceptance.`,
    ]);
    expect(result.valid.size).toBe(0);
  });

  it("allows at most 90 days from approval to expiry", () => {
    expect(
      check({ [A]: acceptance("lib", { approved: 0, days: 90 }) }).problems,
    ).toEqual([]);
    const result = check({ [A]: acceptance("lib", { approved: 0, days: 91 }) });
    expect(result.problems).toEqual([
      `${where(A)}: "expires" may be at most 90 days after "approvedOn" (${day(0)}); it is 91.`,
    ]);
    expect(result.valid.size).toBe(0);
    // With a shorter model, its limit.
    expect(
      checkAcceptances(
        { [A]: acceptance("lib", { approved: 0, days: 31 }) },
        TODAY,
        {
          ...DEADLINES,
          acceptanceDays: 30,
        },
      ).problems,
    ).toHaveLength(1);
  });

  it.each([
    [
      "an id that is no GHSA id",
      { "CVE-2026-0001": acceptance("lib") },
      [`${where("CVE-2026-0001")} is no GHSA id (GHSA-xxxx-xxxx-xxxx).`],
    ],
    [
      "an entry that is no object",
      { [A]: "lib" },
      [`${where(A)} must be an object.`],
    ],
    [
      "an entry that is null",
      { [A]: null },
      [`${where(A)} must be an object.`],
    ],
    [
      "an entry that is a list",
      { [A]: [] },
      [`${where(A)} must be an object.`],
    ],
    [
      "unknown keys",
      { [A]: acceptance("lib", { until: "later", note: "x" }) },
      [
        `${where(A)} has unknown keys (until, note); it may only have package, packages, reason, approvedBy, approvedOn, expires.`,
      ],
    ],
    [
      "both package and packages",
      { [A]: acceptance("lib", { packages: ["lib"] }) },
      [
        `${where(A)} must name its package in "package", or its packages in "packages" (a list without repeats), not both.`,
      ],
    ],
    [
      "neither package nor packages",
      { [A]: { ...acceptance("lib"), package: undefined } },
      null,
    ],
    [
      "an empty package",
      { [A]: acceptance("  ") },
      [
        `${where(A)} must name its package in "package", or its packages in "packages" (a list without repeats), not both.`,
      ],
    ],
    [
      "an empty list of packages",
      { [A]: { ...acceptance("lib"), package: undefined, packages: [] } },
      null,
    ],
    [
      "a list with a package twice",
      {
        [A]: { ...acceptance("lib"), package: undefined, packages: ["a", "a"] },
      },
      null,
    ],
    [
      "a list with a package that is no name",
      {
        [A]: { ...acceptance("lib"), package: undefined, packages: ["a", 1] },
      },
      null,
    ],
    [
      "a reason shorter than a sentence",
      { [A]: acceptance("lib", { reason: "Not used." }) },
      [
        `${where(A)}: "reason" must say in at least a sentence why the advisory does not hurt us.`,
      ],
    ],
    [
      "no reason",
      { [A]: acceptance("lib", { reason: undefined }) },
      [
        `${where(A)}: "reason" must say in at least a sentence why the advisory does not hurt us.`,
      ],
    ],
    [
      "an approver without @",
      { [A]: acceptance("lib", { approvedBy: "alretum" }) },
      [
        `${where(A)}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      ],
    ],
    [
      "an approver that is no login",
      { [A]: acceptance("lib", { approvedBy: "@the developer" }) },
      [
        `${where(A)}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      ],
    ],
    [
      "no approval date",
      { [A]: acceptance("lib", { approvedOn: "yesterday" }) },
      [`${where(A)}: "approvedOn" must be a date (YYYY-MM-DD).`],
    ],
    [
      "an approval in the future",
      { [A]: acceptance("lib", { approved: -1, days: 10 }) },
      [`${where(A)}: "approvedOn" ${day(1)} is in the future.`],
    ],
    [
      "no expiry",
      { [A]: acceptance("lib", { expires: "2026-02-30" }) },
      [`${where(A)}: "expires" must be a date (YYYY-MM-DD).`],
    ],
    [
      "an expiry on the day of the approval",
      { [A]: acceptance("lib", { approved: 0, days: 0 }) },
      [`${where(A)}: "expires" must come after "approvedOn".`],
    ],
    [
      "an expiry before the approval",
      { [A]: acceptance("lib", { approved: 0, days: -5 }) },
      [`${where(A)}: "expires" must come after "approvedOn".`],
    ],
  ])(
    "fails an entry with %s, and does not accept with it",
    (_, entries, problems) => {
      for (const entry of Object.values(entries)) {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          for (const key of Object.keys(entry)) {
            if (entry[key] === undefined) delete entry[key];
          }
        }
      }
      const result = check(entries);
      expect(result.problems).toEqual(
        problems ?? [
          `${where(A)} must name its package in "package", or its packages in "packages" (a list without repeats), not both.`,
        ],
      );
      expect(result.valid.size).toBe(0);
      expect(result.warnings).toEqual([]);
    },
  );

  it("lists every problem of an entry, and checks the others too", () => {
    const result = check({
      [A]: { package: "lib", reason: "x", approvedOn: "x", expires: "y", z: 1 },
      [B]: acceptance("ok"),
    });
    expect(result.problems).toEqual([
      `${where(A)} has unknown keys (z); it may only have package, packages, reason, approvedBy, approvedOn, expires.`,
      `${where(A)}: "reason" must say in at least a sentence why the advisory does not hurt us.`,
      `${where(A)}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      `${where(A)}: "approvedOn" must be a date (YYYY-MM-DD).`,
      `${where(A)}: "expires" must be a date (YYYY-MM-DD).`,
    ]);
    expect([...result.valid]).toEqual([B]);
  });

  it("names the packages of an entry", () => {
    expect(packagesOf({ package: "a" })).toEqual(["a"]);
    expect(packagesOf({ packages: ["a", "b"] })).toEqual(["a", "b"]);
    expect(packagesOf({})).toBeNull();
    expect(packagesOf({ packages: "a" })).toBeNull();
  });

  it("accepts only the packages it names, and only while valid", () => {
    const entries = { [A]: acceptance("lib"), [B]: acceptance("lib") };
    const valid = new Set([A]);
    const finding = (pkg, id) => ({ package: pkg, id, severity: "high" });
    expect(isAccepted(finding("lib", A), entries, valid)).toBe(true);
    expect(isAccepted(finding("other", A), entries, valid)).toBe(false);
    expect(isAccepted(finding("lib", B), entries, valid)).toBe(false);
    expect(isAccepted(finding("lib", C), entries, valid)).toBe(false);
  });
});

describe("obsolete acceptances", () => {
  const entries = {
    [A]: acceptance("lib"),
    [B]: { ...acceptance("a"), package: undefined, packages: ["a", "b"] },
  };
  delete entries[B].package;
  const valid = new Set([A, B]);
  const both = findings(
    ["lib", A, "high"],
    ["a", B, "high"],
    ["b", B, "critical"],
  );
  const obsolete = (head, base, baseAcceptances = entries) =>
    obsoleteAcceptances({
      acceptances: entries,
      valid,
      head,
      base,
      baseAcceptances,
    });
  const LIB_GONE = `${ACCEPTANCES}: "${A}" is no longer needed: the lockfile has no high or critical ${A} for lib. Remove the entry; git keeps its history.`;

  it("keeps an acceptance that still accepts something, for every package it names", () => {
    expect(obsolete(both, both)).toEqual({ problems: [], warnings: [] });
  });

  it("fails one that the pull request made obsolete (the base still had the advisory)", () => {
    const head = findings(["a", B, "high"], ["b", B, "critical"]);
    expect(obsolete(head, both)).toEqual({
      problems: [LIB_GONE],
      warnings: [],
    });
  });

  it("counts an advisory that is only moderate now as gone", () => {
    const head = findings(
      ["lib", A, "moderate"],
      ["a", B, "high"],
      ["b", B, "high"],
    );
    expect(obsolete(head, both).problems).toEqual([LIB_GONE]);
  });

  it("fails one without a base: on main and in the daily run", () => {
    const head = findings(["a", B, "high"], ["b", B, "critical"]);
    expect(obsolete(head, null)).toEqual({
      problems: [LIB_GONE],
      warnings: [],
    });
  });

  it("fails one that the pull request adds or changes", () => {
    const head = findings(["a", B, "high"], ["b", B, "critical"]);
    const base = findings(["a", B, "high"], ["b", B, "critical"]);
    expect(obsolete(head, base, {}).problems).toEqual([LIB_GONE]);
    expect(
      obsolete(head, base, {
        ...entries,
        [A]: { ...entries[A], expires: day(1) },
      }).problems,
    ).toEqual([LIB_GONE]);
  });

  it("only warns when the advisory database changed, not the pull request", () => {
    const head = findings(["a", B, "high"], ["b", B, "critical"]);
    expect(obsolete(head, head)).toEqual({
      problems: [],
      warnings: [
        `${LIB_GONE} The advisory database changed, not this pull request, so it only warns here; it fails on main.`,
      ],
    });
  });

  it("names the packages of a list that no longer need it", () => {
    const head = findings(["lib", A, "high"], ["a", B, "high"]);
    expect(obsolete(head, null).problems).toEqual([
      `${ACCEPTANCES}: "${B}" is no longer needed: the lockfile has no high or critical ${B} for b. Remove those packages from the entry, or the entry; git keeps its history.`,
    ]);
  });
});

describe("new and existing advisories", () => {
  const head = findings(
    ["lib", A, "high"],
    ["crit", B, "critical"],
    ["mod", C, "moderate"],
  );
  const states = (classified) =>
    classified.map(({ finding, status }) => `${finding.package} ${status}`);

  it("sorts each high or critical advisory: new, existing or accepted", () => {
    const none = { acceptances: {}, valid: new Set() };
    expect(states(classify({ head, base: new Map(), ...none }))).toEqual([
      "crit new",
      "lib new",
    ]);
    expect(states(classify({ head, base: head, ...none }))).toEqual([
      "crit existing",
      "lib existing",
    ]);
    // Without a base (main, the daily run), every advisory is an existing one.
    expect(states(classify({ head, base: null, ...none }))).toEqual([
      "crit existing",
      "lib existing",
    ]);
    // Keyed on package and id: the same advisory on another package is new.
    const other = findings(["other", A, "high"], ["crit", B, "critical"]);
    expect(states(classify({ head, base: other, ...none }))).toEqual([
      "crit existing",
      "lib new",
    ]);
    expect(
      states(
        classify({
          head,
          base: new Map(),
          acceptances: { [A]: acceptance("lib") },
          valid: new Set([A]),
        }),
      ),
    ).toEqual(["crit new", "lib accepted"]);
  });

  const judge = (classified, published = new Map()) =>
    judgeFindings({
      classified,
      published,
      acceptances: { [A]: acceptance("lib") },
      now: NOW,
    });
  const one = (pkg, id, severity, status) => [
    { finding: { package: pkg, id, severity }, status },
  ];

  it("fails a new advisory at once, without asking when it was published", () => {
    const result = judge(one("lib", B, "high", "new"));
    expect(result).toEqual({
      problems: [
        `lib: ${B} (high) is new: the base branch's lockfile does not have it, and new risk fails at once. Upgrade, replace or remove the package; if the advisory does not hurt us, ask the developer for an acceptance in ${ACCEPTANCES}.`,
      ],
      warnings: [],
      rows: [
        {
          package: "lib",
          id: B,
          severity: "high",
          state: "new in this pull request: fails",
        },
      ],
    });
  });

  it("passes an accepted advisory, with its expiry in the summary", () => {
    const result = judge(one("lib", A, "critical", "accepted"));
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rows[0].state).toBe(
      `accepted until ${acceptance("lib").expires}`,
    );
  });

  it.each([
    ["high", 14],
    ["critical", 3],
  ])(
    "gives an existing %s advisory %i days, warning until then",
    (severity, days) => {
      const published = (at) => new Map([[A, at]]);
      const at = (age) =>
        judge(one("lib", A, severity, "existing"), published(ago(age)));
      const inside = at(days - 0.01);
      const since = ago(days - 0.01);
      const deadline = new Date(since.getTime() + days * DAY);
      expect(inside.problems).toEqual([]);
      expect(inside.warnings).toEqual([
        `lib: ${A} (${severity}), published ${formatTime(since)}: fails from ${formatTime(deadline)} (${days} days for ${severity}) unless it is fixed, accepted or overridden. Upgrade, replace or remove the package; an accepted advisory needs the developer's yes.`,
      ]);
      expect(inside.rows[0].state).toBe(`fails from ${formatTime(deadline)}`);
      // From the deadline on, it fails.
      const past = at(days);
      expect(past.warnings).toEqual([]);
      expect(past.problems).toEqual([
        `lib: ${A} (${severity}), published ${formatTime(ago(days))}: its ${days}-day grace period ended ${formatTime(NOW)}. Upgrade, replace or remove the package; if the advisory does not hurt us, ask the developer for an acceptance in ${ACCEPTANCES}.`,
      ]);
      expect(past.rows[0].state).toBe(
        `grace period ended ${formatTime(NOW)}: fails`,
      );
      expect(at(400).problems).toHaveLength(1);
    },
  );

  it("fails closed without the publication of an existing advisory", () => {
    expect(() => judge(one("lib", A, "high", "existing"))).toThrow(
      new CheckError(`No publication date for ${A}.`),
    );
  });

  it("never fails a moderate or low advisory", () => {
    const quiet = findings(
      ["a", A, "moderate"],
      ["b", B, "low"],
      ["c", C, "info"],
    );
    const classified = classify({
      head: quiet,
      base: new Map(),
      acceptances: {},
      valid: new Set(),
    });
    expect(classified).toEqual([]);
    expect(judge(classified)).toEqual({ problems: [], warnings: [], rows: [] });
  });
});

describe("overrides", () => {
  it("names the package of an override key", () => {
    expect(packageOfKey("lib")).toBe("lib");
    expect(packageOfKey("lib@^1.2.0")).toBe("lib");
    expect(packageOfKey("@scope/lib")).toBe("@scope/lib");
    expect(packageOfKey("@scope/lib@2")).toBe("@scope/lib");
  });

  it("lists each inner key as its own override", () => {
    expect(
      overrideLeaves({
        "@prisma/config": { effect: "3.22.4", "deepmerge-ts": "8.0.2" },
        htmlparser2: { domutils: "4.1.2" },
        "lib@1": { ".": "1.0.1", "dep@2": { deeper: "3.0.0" } },
        top: "1.0.0",
      }),
    ).toEqual([
      {
        path: ["@prisma/config", "effect"],
        name: "@prisma/config > effect",
        package: "effect",
      },
      {
        path: ["@prisma/config", "deepmerge-ts"],
        name: "@prisma/config > deepmerge-ts",
        package: "deepmerge-ts",
      },
      {
        path: ["htmlparser2", "domutils"],
        name: "htmlparser2 > domutils",
        package: "domutils",
      },
      { path: ["lib@1", "."], name: "lib@1 > .", package: "lib" },
      {
        path: ["lib@1", "dep@2", "deeper"],
        name: "lib@1 > dep@2 > deeper",
        package: "deeper",
      },
      { path: ["top"], name: "top", package: "top" },
    ]);
    expect(overrideLeaves(undefined)).toEqual([]);
    expect(overrideLeaves({ ".": "1.0.0" })).toEqual([
      { path: ["."], name: ".", package: "." },
    ]);
  });

  it("finds an override by its path", () => {
    const overrides = { a: { b: "1.0.0" }, c: "2.0.0" };
    expect(hasLeaf(overrides, ["a", "b"])).toBe(true);
    expect(hasLeaf(overrides, ["c"])).toBe(true);
    expect(hasLeaf(overrides, ["a"])).toBe(false);
    expect(hasLeaf(overrides, ["a", "x"])).toBe(false);
    expect(hasLeaf(overrides, ["c", "x"])).toBe(false);
    expect(hasLeaf(undefined, ["a", "b"])).toBe(false);
  });

  it("removes one override, the objects it leaves empty, and `overrides` when nothing is left", () => {
    const pkg = {
      name: "app",
      overrides: {
        a: { b: "1.0.0", c: "2.0.0" },
        d: { e: { f: "3.0.0" } },
        g: "4.0.0",
      },
    };
    const before = structuredClone(pkg);
    expect(withoutOverride(pkg, ["a", "b"]).overrides).toEqual({
      a: { c: "2.0.0" },
      d: { e: { f: "3.0.0" } },
      g: "4.0.0",
    });
    expect(withoutOverride(pkg, ["d", "e", "f"]).overrides).toEqual({
      a: { b: "1.0.0", c: "2.0.0" },
      g: "4.0.0",
    });
    expect(withoutOverride(pkg, ["g"]).overrides).toEqual({
      a: { b: "1.0.0", c: "2.0.0" },
      d: { e: { f: "3.0.0" } },
    });
    expect(
      withoutOverride({ name: "app", overrides: { x: { y: "1" } } }, [
        "x",
        "y",
      ]),
    ).toEqual({
      name: "app",
    });
    expect(pkg).toEqual(before);
  });

  it("lists the package versions npm would install instead", () => {
    const before = {
      packages: {
        "": { name: "app", version: "1.0.0" },
        "node_modules/a": { version: "1.0.0" },
        "node_modules/x/node_modules/b": { version: "2.0.0" },
        "node_modules/linked": { link: true, resolved: "packages/linked" },
      },
    };
    const after = {
      packages: {
        "": { name: "app", version: "1.0.1" },
        "node_modules/a": { version: "1.0.0" },
        "node_modules/x/node_modules/b": { version: "1.9.0" },
        "node_modules/@scope/c": { version: "3.0.0" },
        "node_modules/alias": { name: "real-name", version: "4.0.0" },
        "node_modules/linked": { link: true, resolved: "packages/other" },
        "packages/linked": { name: "linked", version: "0.0.1" },
      },
    };
    expect(addedVersions(before, after)).toEqual([
      { name: "@scope/c", version: "3.0.0" },
      { name: "b", version: "1.9.0" },
      { name: "linked", version: "0.0.1" },
      { name: "real-name", version: "4.0.0" },
    ]);
    expect(addedVersions(after, after)).toEqual([]);
    expect(addedVersions({}, null)).toEqual([]);
  });

  it("is still needed when removing it brings back a high or critical advisory, on any package", () => {
    const now = findings(["lib", A, "moderate"]);
    expect(stillNeeded(now, findings(["dep", B, "high"]))).toBe(true);
    expect(stillNeeded(now, findings(["lib", A, "critical"]))).toBe(true);
    // Only what the lockfile does not have now.
    expect(
      stillNeeded(findings(["dep", B, "high"]), findings(["dep", B, "high"])),
    ).toBe(false);
    expect(
      stillNeeded(now, findings(["lib", A, "moderate"], ["x", C, "low"])),
    ).toBe(false);
    expect(stillNeeded(now, new Map())).toBe(false);
  });

  describe("an override that is no longer needed", () => {
    const leaf = {
      path: ["parent", "lib"],
      name: "parent > lib",
      package: "lib",
    };
    const WHAT = `override "parent > lib" in package.json is no longer needed: without it, npm resolves no high or critical advisory that the lockfile does not have now.`;
    const REMOVE =
      "Remove it and its record in .github/dependency-overrides.json; git keeps their history.";
    const judge = (onBase, added = []) =>
      judgeObsoleteOverride({ leaf, onBase, added, now: NOW });

    it("fails at once when the pull request made it unnecessary", () => {
      expect(
        judge("needed", [{ name: "lib", version: "2.0.0", published: ago(1) }]),
      ).toEqual({
        problem: `${WHAT} On the base branch it was still needed, so this pull request made it unnecessary. ${REMOVE}`,
      });
    });

    it("fails at once when the pull request adds it", () => {
      expect(judge("absent")).toEqual({
        problem: `${WHAT} The base branch has no such override, so this pull request adds one that is not needed. ${REMOVE}`,
      });
    });

    it("fails at once when removing it changes nothing", () => {
      for (const onBase of [null, "obsolete"]) {
        expect(judge(onBase)).toEqual({
          problem: `${WHAT} Removing it changes nothing in the lockfile. ${REMOVE}`,
        });
      }
    });

    it("warns for 14 days from the release of the newest version npm would install instead, then fails", () => {
      const added = (age) => [
        { name: "lib", version: "2.0.0", published: ago(age) },
        { name: "helper", version: "1.1.0", published: ago(300) },
      ];
      const released = ago(13.9);
      const deadline = new Date(released.getTime() + 14 * DAY);
      const INSTEAD = (at) =>
        `Without it, npm installs lib@2.0.0, helper@1.1.0; the newest, lib@2.0.0, was released ${formatTime(at)}.`;
      expect(judge(null, added(13.9))).toEqual({
        warning: `${WHAT} ${INSTEAD(released)} ${REMOVE} From ${formatTime(deadline)} this check fails.`,
      });
      expect(judge("obsolete", added(13.9)).warning).toBeDefined();
      expect(judge(null, added(14))).toEqual({
        problem: `${WHAT} ${INSTEAD(ago(14))} Its 14-day grace period ended ${formatTime(NOW)}. ${REMOVE}`,
      });
    });
  });
});

describe("the deadlines only get shorter", () => {
  const where = "main";
  it("passes the same, shorter periods and more severities", () => {
    expect(checkDeadlines(DEADLINES, DEADLINES, where)).toEqual([]);
    expect(
      checkDeadlines(
        {
          grace: { moderate: 30, high: 7, critical: 1 },
          acceptanceDays: 30,
          overrideGraceDays: 0,
        },
        DEADLINES,
        where,
      ),
    ).toEqual([]);
  });

  it("fails a longer period, a severity dropped, and a value that is no number", () => {
    const floor = (what, now, was) =>
      `${SELF}: ${what} is ${now}, but ${was} on main. The deadlines may only get shorter (AGENTS.md, section 7); a looser one needs a deliberate change to this comparison, approved by the code owner.`;
    expect(
      checkDeadlines(
        { grace: { high: 30 }, acceptanceDays: 365, overrideGraceDays: "14" },
        DEADLINES,
        where,
      ),
    ).toEqual([
      floor("the grace period for high", 30, 14),
      floor("the grace period for critical", "gone", 3),
      floor("the longest acceptance", 365, 90),
      floor(
        "the grace period of an override that is no longer needed",
        '"14"',
        14,
      ),
    ]);
    expect(
      checkDeadlines(
        { ...DEADLINES, grace: { high: -1, critical: Number.NaN } },
        DEADLINES,
        where,
      ),
    ).toEqual([
      floor("the grace period for high", -1, 14),
      floor("the grace period for critical", "null", 3),
    ]);
  });

  it("fails without the base branch's deadlines to compare with", () => {
    for (const base of [null, undefined, 14]) {
      expect(checkDeadlines(DEADLINES, base, where)).toEqual([
        `${SELF} on main has no DEADLINES to compare this copy's with, so this check cannot tell whether they got looser.`,
      ]);
    }
  });

  it("is the approved model: 14 days for high, 3 for critical, acceptances up to 90 days, 14 for an override", () => {
    expect(DEADLINES).toEqual({
      grace: { high: 14, critical: 3 },
      acceptanceDays: 90,
      overrideGraceDays: 14,
    });
  });
});

describe("the world: npm, the registry and GitHub", () => {
  /** A spawn that records its calls and answers with `answer(args, options)`. */
  const fakeSpawn = (answer) => {
    const calls = [];
    const spawn = (command, args, options) => {
      calls.push({ command, args, options });
      return answer(args, options);
    };
    return { spawn, calls };
  };

  it("audits every dependency type, against the registry, on the locked versions", () => {
    expect(AUDIT_ARGS).toEqual([
      "audit",
      "--json",
      "--include=dev",
      "--include=optional",
      "--include=peer",
      "--offline=false",
      "--package-lock=true",
    ]);
    expect(RESOLVE_ARGS).toEqual([
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--include=dev",
      "--include=optional",
      "--include=peer",
      "--offline=false",
      "--package-lock=true",
    ]);
  });

  it("runs npm in the folder it is given, and fails closed when npm cannot start", () => {
    const { spawn, calls } = fakeSpawn(() => ({
      status: 0,
      stdout: "x",
      stderr: "",
    }));
    expect(runNpm(["view"], "/some/dir", { spawn })).toEqual({
      status: 0,
      stdout: "x",
      stderr: "",
    });
    expect(calls[0]).toMatchObject({
      command: "npm",
      args: ["view"],
      options: { cwd: "/some/dir" },
    });
    const broken = fakeSpawn(() => ({ error: new Error("spawn npm ENOENT") }));
    expect(() => runNpm(["audit"], ".", { spawn: broken.spawn })).toThrow(
      new CheckError("npm audit could not run: spawn npm ENOENT"),
    );
  });

  it("reads the audit, also when npm exits 1 for its findings", () => {
    const { spawn, calls } = fakeSpawn(() => ({
      status: 1,
      stdout: JSON.stringify(report({ lib: [advisory("lib", A)] })),
      stderr: "",
    }));
    expect([...auditIn("/dir", { spawn }).keys()]).toEqual([
      findingKey("lib", A),
    ]);
    expect(calls[0].args).toEqual(AUDIT_ARGS);
  });

  it("fails closed on an audit that is no JSON", () => {
    const { spawn } = fakeSpawn(() => ({
      status: 1,
      stdout: "",
      stderr: "a\nb\nc\nd\ne\nnpm error audit endpoint returned an error\n",
    }));
    expect(() => auditIn("/dir", { spawn })).toThrow(
      new CheckError(
        "npm audit gave no JSON (exit 1): b\nc\nd\ne\nnpm error audit endpoint returned an error",
      ),
    );
    const silent = fakeSpawn(() => ({
      status: 1,
      stdout: "{",
      stderr: undefined,
    }));
    expect(() => auditIn("/dir", { spawn: silent.spawn })).toThrow(
      new CheckError("npm audit gave no JSON (exit 1): no output"),
    );
  });

  describe("in a folder", () => {
    let dir;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "advisories-test-"));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("re-resolves the lockfile and reads it back", () => {
      const { spawn, calls } = fakeSpawn((args, { cwd }) => {
        writeFileSync(
          join(cwd, "package-lock.json"),
          '{ "lockfileVersion": 3 }',
        );
        return { status: 0, stdout: "", stderr: "" };
      });
      expect(resolveIn(dir, { spawn })).toEqual({ lockfileVersion: 3 });
      expect(calls[0].args).toEqual(RESOLVE_ARGS);
    });

    it("fails closed when npm cannot re-resolve it", () => {
      const { spawn } = fakeSpawn(() => ({
        status: 1,
        stdout: "",
        stderr: "npm error ERESOLVE could not resolve",
      }));
      expect(() => resolveIn(dir, { spawn })).toThrow(
        new CheckError(
          "npm could not re-resolve the lockfile without an override (exit 1): npm error ERESOLVE could not resolve",
        ),
      );
      const silent = fakeSpawn(() => ({ status: 1, stdout: "", stderr: "" }));
      expect(() => resolveIn(dir, { spawn: silent.spawn })).toThrow(
        /\(exit 1\): no output$/,
      );
    });

    it("writes the files into a temporary folder and removes it, also after an error", () => {
      let seen;
      expect(
        inTemporaryFolder({ "a.txt": "A", "b.json": "{}" }, (folder) => {
          seen = folder;
          return readFileSync(join(folder, "a.txt"), "utf8");
        }),
      ).toBe("A");
      expect(existsSync(seen)).toBe(false);
      expect(() =>
        inTemporaryFolder({}, (folder) => {
          seen = folder;
          throw new Error("boom");
        }),
      ).toThrow("boom");
      expect(existsSync(seen)).toBe(false);
    });
  });

  it("reads a release time from the registry, and fails closed without one", () => {
    const time = { "1.0.0": "2026-01-02T03:04:05.000Z", modified: "x" };
    const { spawn, calls } = fakeSpawn(() => ({
      status: 0,
      stdout: JSON.stringify(time),
      stderr: "",
    }));
    expect(releaseTime("lib", "1.0.0", { spawn }).toISOString()).toBe(
      "2026-01-02T03:04:05.000Z",
    );
    expect(calls[0].args).toEqual(["view", "lib", "time", "--json"]);
    expect(() => releaseTime("lib", "9.9.9", { spawn })).toThrow(
      new CheckError(
        "The registry gives no release time for lib@9.9.9 (npm view, exit 0): no output",
      ),
    );
    const failed = fakeSpawn(() => ({
      status: 1,
      stdout: "",
      stderr: "npm error E404",
    }));
    expect(() => releaseTime("lib", "1.0.0", { spawn: failed.spawn })).toThrow(
      new CheckError(
        "The registry gives no release time for lib@1.0.0 (npm view, exit 1): npm error E404",
      ),
    );
  });

  describe("GitHub's advisory database", () => {
    const answer = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (body instanceof Error) throw body;
        return body;
      },
    });
    const fakeFetch = (response) => {
      const calls = [];
      const fetch = async (url, options) => {
        calls.push({ url, options });
        if (response instanceof Error) throw response;
        return response;
      };
      return { fetch, calls };
    };

    it("asks for the advisory, with the token when there is one", async () => {
      const { fetch, calls } = fakeFetch(answer(200, { ghsa_id: A }));
      expect(await fetchAdvisory(A, { token: "t0ken", fetch })).toEqual({
        ghsa_id: A,
      });
      expect(calls[0].url).toBe(`https://api.github.com/advisories/${A}`);
      expect(calls[0].options.headers).toEqual({
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "advisory-deadline-check",
        Authorization: "Bearer t0ken",
      });
      expect(calls[0].options.signal).toBeInstanceOf(AbortSignal);
      await fetchAdvisory(A, { token: undefined, fetch });
      expect(calls[1].options.headers.Authorization).toBeUndefined();
    });

    it.each([
      [
        "it cannot be reached",
        new TypeError("fetch failed"),
        undefined,
        `GitHub's advisory database could not be reached for ${A} (fetch failed).`,
      ],
      [
        "it does not know the advisory",
        answer(404, {}),
        "t",
        `GitHub's advisory database answered 404 for ${A}.`,
      ],
      [
        "it limits the requests, without a token",
        answer(403, {}),
        undefined,
        `GitHub's advisory database answered 403 for ${A}: probably its rate limit; set GITHUB_TOKEN.`,
      ],
      [
        "it limits the requests, with a token",
        answer(429, {}),
        "t",
        `GitHub's advisory database answered 429 for ${A}: probably its rate limit.`,
      ],
      [
        "it answers with no JSON",
        answer(200, new SyntaxError("Unexpected token <")),
        "t",
        `GitHub's advisory database gave no JSON for ${A} (Unexpected token <).`,
      ],
    ])("fails closed when %s", async (_, response, token, message) => {
      const { fetch } = fakeFetch(response);
      await expect(fetchAdvisory(A, { token, fetch })).rejects.toThrow(
        new CheckError(message),
      );
    });

    it("uses the global fetch by default", async () => {
      const real = globalThis.fetch;
      const { fetch, calls } = fakeFetch(answer(200, { ghsa_id: B }));
      globalThis.fetch = fetch;
      try {
        expect(await fetchAdvisory(B, {})).toEqual({ ghsa_id: B });
      } finally {
        globalThis.fetch = real;
      }
      expect(calls).toHaveLength(1);
    });
  });

  it("gathers the facts on copies in temporary folders, never in the checkout", async () => {
    const folders = [];
    const { spawn, calls } = fakeSpawn((args, { cwd }) => {
      folders.push(cwd);
      if (args[0] === "audit") {
        expect(readFileSync(join(cwd, "package.json"), "utf8")).toBe("PKG");
        expect(readFileSync(join(cwd, "package-lock.json"), "utf8")).toMatch(
          /^LOCK|\{/,
        );
        return {
          status: 1,
          stdout: JSON.stringify(report({ lib: [advisory("lib", A)] })),
        };
      }
      if (args[0] === "install") {
        writeFileSync(join(cwd, "package-lock.json"), '{ "packages": {} }');
        return { status: 0, stdout: "", stderr: "" };
      }
      return {
        status: 0,
        stdout: JSON.stringify({ "1.0.0": "2026-01-01T00:00:00Z" }),
      };
    });
    const fetched = [];
    const world = realWorld(
      { GITHUB_TOKEN: "t0ken" },
      {
        spawn,
        fetch: async (url, options) => {
          fetched.push(options.headers.Authorization);
          return { ok: true, status: 200, json: async () => ({ url }) };
        },
      },
    );
    expect([...world.audit({ pkg: "PKG", lock: "LOCK" }).keys()]).toEqual([
      findingKey("lib", A),
    ]);
    const resolved = world.resolve({ pkg: "PKG", lock: "LOCK" });
    expect(resolved.lockfile).toEqual({ packages: {} });
    expect([...resolved.findings.keys()]).toEqual([findingKey("lib", A)]);
    expect(world.released("lib", "1.0.0").toISOString()).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    // Asked once per version.
    world.released("lib", "1.0.0");
    expect(calls.filter(({ args }) => args[0] === "view")).toHaveLength(1);
    expect(await world.advisory(A)).toEqual({
      url: `https://api.github.com/advisories/${A}`,
    });
    expect(fetched).toEqual(["Bearer t0ken"]);
    for (const folder of folders.slice(0, 3)) {
      expect(
        folder.startsWith(tmpdir()) || folder.includes("advisories-"),
      ).toBe(true);
      expect(existsSync(folder)).toBe(false);
    }
  });
});

describe("the job summary", () => {
  it("lists the advisories, the overrides, the failures and the warnings", () => {
    expect(
      summaryOf({
        rows: [
          { package: "lib", id: A, severity: "high", state: "fails from x" },
        ],
        overrides: [{ name: "a > b", state: "still needed" }],
        problems: ["P1"],
        warnings: ["W1", "W2"],
        note: "NOTE",
      }),
    ).toBe(
      [
        "## Dependency advisories",
        "",
        "NOTE",
        "",
        "| Package | Advisory | Severity | State |",
        "| --- | --- | --- | --- |",
        `| lib | [${A}](https://github.com/advisories/${A}) | high | fails from x |`,
        "",
        "| npm override | State |",
        "| --- | --- |",
        "| a > b | still needed |",
        "",
        "### Fails",
        "",
        "- P1",
        "",
        "### Warnings",
        "",
        "- W1",
        "- W2",
        "",
        "",
      ].join("\n"),
    );
  });

  it("says when there is nothing", () => {
    expect(
      summaryOf({
        rows: [],
        overrides: [],
        problems: [],
        warnings: [],
        note: "N",
      }),
    ).toBe(
      "## Dependency advisories\n\nN\n\nNo high or critical advisory in the lockfile.\n\n",
    );
  });
});

// main() with a made-up world: the audits are keyed on the lockfile's text,
// the advisories on their id, the release times on name@version.
describe("main", () => {
  let dir;
  const git = (...args) =>
    spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  const write = (files) => {
    for (const [name, text] of Object.entries(files)) {
      if (text === null) {
        rmSync(join(dir, name), { force: true });
        continue;
      }
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
  };
  const commit = (message) => {
    git("add", "-A");
    expect(git("commit", "-q", "-m", message).status).toBe(0);
  };
  const pkgWith = (overrides) =>
    `${JSON.stringify({ name: "app", version: "1.0.0", ...(overrides ? { overrides } : {}) }, null, 2)}\n`;
  /** A lockfile; `versions` ({ name: version }) tells them apart. */
  const lockWith = (versions = {}) =>
    `${JSON.stringify({
      name: "app",
      lockfileVersion: 3,
      packages: {
        "": { name: "app", version: "1.0.0" },
        ...Object.fromEntries(
          Object.entries(versions).map(([name, version]) => [
            `node_modules/${name}`,
            { version },
          ]),
        ),
      },
    })}\n`;

  /**
   * A made-up world. `audits`: lockfile text to findings. `resolutions`:
   * (package.json without the override, parsed; lockfile text) to
   * { lockfile, findings }. `advisories`: id to GitHub's answer, or an Error.
   */
  const fakeWorld = ({
    audits = {},
    resolutions,
    advisories = {},
    releases = {},
  }) => {
    const calls = { audit: [], resolve: [], advisory: [], released: [] };
    return {
      calls,
      audit: ({ pkg, lock }) => {
        calls.audit.push({ pkg, lock });
        if (!Object.hasOwn(audits, lock))
          throw new Error(`no audit for ${lock}`);
        const result = audits[lock];
        if (result instanceof Error) throw result;
        return result;
      },
      resolve: ({ pkg, lock }) => {
        calls.resolve.push({ pkg: JSON.parse(pkg), lock });
        return resolutions(JSON.parse(pkg), lock);
      },
      advisory: async (id) => {
        calls.advisory.push(id);
        const result = advisories[id];
        if (result instanceof Error) throw result;
        if (result === undefined) throw new Error(`no advisory ${id}`);
        return result;
      },
      released: (name, version) => {
        calls.released.push(`${name}@${version}`);
        return releases[`${name}@${version}`];
      },
    };
  };
  const run = async (world, { argv = [], env = {}, now = NOW } = {}) => {
    const out = [];
    const err = [];
    const code = await main({
      cwd: dir,
      now,
      log: (text) => out.push(text),
      error: (text) => err.push(text),
      argv,
      env,
      world,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const published = (age) => ({
    ghsa_id: A,
    published_at: ago(age).toISOString(),
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "advisories-main-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("without a base (main, the daily run)", () => {
    const LOCK = lockWith({ lib: "1.0.0" });
    beforeEach(() => {
      write({ "package.json": pkgWith(), "package-lock.json": LOCK });
    });

    it("passes without advisories, and says so", async () => {
      const world = fakeWorld({ audits: { [LOCK]: new Map() } });
      const result = await run(world);
      expect(result).toEqual({
        code: 0,
        out: "Advisory check: no high or critical advisory; no npm overrides.\nNo base branch: every advisory counts as an existing one (outside a pull request).",
        err: "",
      });
      expect(world.calls.advisory).toEqual([]);
    });

    it("warns about an existing advisory inside its grace period, in the log and the job summary", async () => {
      const summary = join(dir, "summary.md");
      const world = fakeWorld({
        audits: {
          [LOCK]: findings(["lib", A, "high"], ["lib", B, "moderate"]),
        },
        advisories: { [A]: published(2) },
      });
      const result = await run(world, {
        env: { GITHUB_STEP_SUMMARY: summary },
      });
      expect(result.code).toBe(0);
      expect(result.err).toBe("");
      expect(result.out).toContain(
        `Advisory check: lib ${A} (high): fails from ${formatTime(new Date(ago(2).getTime() + 14 * DAY))}.`,
      );
      expect(result.out).toContain(
        `::warning file=package-lock.json::Advisory check: lib: ${A} (high), published ${formatTime(ago(2))}: fails from`,
      );
      expect(result.out).toContain(
        "Advisory check: 1 high or critical advisory, none failing yet; no npm overrides.",
      );
      expect(world.calls.advisory).toEqual([A]);
      const text = readFileSync(summary, "utf8");
      expect(text).toContain(
        `| lib | [${A}](https://github.com/advisories/${A}) | high | fails from`,
      );
      expect(text).toContain("### Warnings");
    });

    it("fails an existing advisory past its grace period", async () => {
      const world = fakeWorld({
        audits: {
          [LOCK]: findings(["lib", A, "critical"], ["dep", B, "critical"]),
        },
        advisories: { [A]: published(3), [B]: { ...published(1), ghsa_id: B } },
      });
      const result = await run(world);
      expect(result.code).toBe(1);
      expect(result.err).toContain("Advisory check failed:\n");
      expect(result.err).toContain(
        `  - lib: ${A} (critical), published ${formatTime(ago(3))}: its 3-day grace period ended ${formatTime(NOW)}.`,
      );
      expect(result.err).not.toContain(`dep: ${B}`);
      expect(result.out).toContain(
        `::warning file=package-lock.json::Advisory check: dep: ${B} (critical)`,
      );
      expect(result.err).toContain(
        'See "Dependency overrides and the audit gate" in AGENTS.md',
      );
    });

    it("passes an accepted advisory without asking GitHub, and fails a malformed or expired acceptance", async () => {
      const world = fakeWorld({
        audits: { [LOCK]: findings(["lib", A, "high"]) },
      });
      write({
        [ACCEPTANCES]: JSON.stringify({
          advisories: { [A]: acceptance("lib") },
        }),
      });
      const passed = await run(world);
      expect(passed.code).toBe(0);
      expect(passed.out).toContain(
        `Advisory check: lib ${A} (high): accepted until ${acceptance("lib").expires}.`,
      );
      expect(world.calls.advisory).toEqual([]);

      write({
        [ACCEPTANCES]: JSON.stringify({
          advisories: { [A]: acceptance("lib", { approved: 100, days: 90 }) },
        }),
      });
      const expired = fakeWorld({
        audits: { [LOCK]: findings(["lib", A, "high"]) },
        advisories: { [A]: published(1) },
      });
      const failed = await run(expired);
      expect(failed.code).toBe(1);
      expect(failed.err).toContain(`"${A}" expired on ${day(-10)}`);
    });

    it("fails an acceptance that is no longer needed", async () => {
      write({
        [ACCEPTANCES]: JSON.stringify({
          advisories: { [A]: acceptance("lib") },
        }),
      });
      const result = await run(fakeWorld({ audits: { [LOCK]: new Map() } }));
      expect(result.code).toBe(1);
      expect(result.err).toContain(`"${A}" is no longer needed`);
    });

    describe("npm overrides", () => {
      const OVERRIDES = { parent: { lib: "2.0.0" } };
      const FIXED = JSON.parse(lockWith({ lib: "2.1.0", helper: "1.0.0" }));
      beforeEach(() => {
        write({ "package.json": pkgWith(OVERRIDES) });
      });

      it("passes an override that is still needed", async () => {
        const world = fakeWorld({
          audits: { [LOCK]: new Map() },
          resolutions: (pkg, lock) => {
            expect(pkg.overrides).toBeUndefined();
            expect(lock).toBe(LOCK);
            return {
              lockfile: JSON.parse(LOCK),
              findings: findings(["lib", A, "high"]),
            };
          },
        });
        const result = await run(world);
        expect(result.code).toBe(0);
        expect(result.out).toContain(
          'Advisory check: npm override "parent > lib": still needed.',
        );
        expect(result.out).toContain(
          "no high or critical advisory; 1 npm override checked.",
        );
        expect(world.calls.released).toEqual([]);
      });

      it("warns about one that upstream made unnecessary, for 14 days from the fix's release, then fails", async () => {
        const world = (age) =>
          fakeWorld({
            audits: { [LOCK]: new Map() },
            resolutions: () => ({ lockfile: FIXED, findings: new Map() }),
            releases: { "lib@2.1.0": ago(age), "helper@1.0.0": ago(400) },
          });
        const warned = await run(world(3));
        expect(warned.code).toBe(0);
        expect(warned.out).toContain(
          'npm override "parent > lib": no longer needed: warns.',
        );
        expect(warned.out).toContain(
          '::warning file=package-lock.json::Advisory check: override "parent > lib" in package.json is no longer needed',
        );
        const failed = await run(world(15));
        expect(failed.code).toBe(1);
        expect(failed.err).toContain("Its 14-day grace period ended");
      });

      it("fails one whose removal changes nothing", async () => {
        const world = fakeWorld({
          audits: { [LOCK]: new Map() },
          resolutions: () => ({
            lockfile: JSON.parse(LOCK),
            findings: new Map(),
          }),
        });
        const result = await run(world);
        expect(result.code).toBe(1);
        expect(result.err).toContain(
          "Removing it changes nothing in the lockfile.",
        );
      });
    });

    it.each([
      [
        "GitHub's advisory database cannot be reached",
        () =>
          fakeWorld({
            audits: { [LOCK]: findings(["lib", A, "high"]) },
            advisories: {
              [A]: new CheckError(
                `GitHub's advisory database could not be reached for ${A} (fetch failed).`,
              ),
            },
          }),
        `Advisory check: could not check. GitHub's advisory database could not be reached for ${A} (fetch failed).`,
      ],
      [
        "npm audit fails",
        () =>
          fakeWorld({
            audits: { [LOCK]: new CheckError("npm audit failed: ENOLOCK") },
          }),
        "Advisory check: could not check. npm audit failed: ENOLOCK",
      ],
    ])("fails closed with exit code 2 when %s", async (_, world, message) => {
      const result = await run(world());
      expect(result.code).toBe(2);
      expect(result.err).toBe(
        `${message}\n\nThe check fails rather than pass without knowing. If a service was unreachable, run the job again.`,
      );
    });

    it("fails closed when GitHub cannot be reached through the real client", async () => {
      const world = {
        ...fakeWorld({ audits: { [LOCK]: findings(["lib", A, "high"]) } }),
        advisory: (id) =>
          fetchAdvisory(id, {
            fetch: async () => {
              throw new TypeError("fetch failed");
            },
          }),
      };
      const result = await run(world);
      expect(result.code).toBe(2);
      expect(result.err).toContain(
        `could not check. GitHub's advisory database could not be reached for ${A} (fetch failed).`,
      );
    });

    it("fails closed without package.json or the lockfile, or with a broken acceptances file", async () => {
      write({ "package-lock.json": null });
      const missing = await run(fakeWorld({}));
      expect(missing.code).toBe(2);
      expect(missing.err).toContain(
        "package.json and package-lock.json are needed.",
      );
      write({ "package-lock.json": LOCK, [ACCEPTANCES]: "{ nope" });
      const broken = await run(fakeWorld({ audits: { [LOCK]: new Map() } }));
      expect(broken.code).toBe(2);
      expect(broken.err).toContain(
        "accepted-advisories.json is not valid JSON",
      );
    });

    it.each([
      [["--nope"], {}, "Unknown argument: --nope"],
      [["--base"], {}, '--base needs a git ref, got ""'],
      [
        [],
        { GITHUB_EVENT_NAME: "pull_request" },
        "GITHUB_BASE_REF is not set in a pull request run, so the base branch to compare with is unknown",
      ],
    ])(
      "refuses the arguments %j with exit code 2",
      async (argv, env, message) => {
        const result = await run(fakeWorld({}), { argv, env });
        expect(result.code).toBe(2);
        expect(result.err).toBe(
          `${message}\n\nUsage: node scripts/check-advisories.mjs [--base <git ref>] (in a pull request run the base is origin/$GITHUB_BASE_REF)`,
        );
      },
    );

    it("lets other errors through", async () => {
      const world = fakeWorld({ audits: { [LOCK]: new TypeError("a bug") } });
      await expect(run(world)).rejects.toThrow("a bug");
    });
  });

  // A throwaway git repository: main is the base, feature the pull request.
  describe("in a pull request", () => {
    const BASE_LOCK = lockWith({ lib: "1.0.0" });
    const HEAD_LOCK = lockWith({ lib: "1.0.0", vulnerable: "0.1.0" });
    const scripts = Object.fromEntries(
      ["check-advisories.mjs", "check-dependency-policy.mjs"].map((name) => [
        `scripts/${name}`,
        readFileSync(
          fileURLToPath(new URL(`./${name}`, import.meta.url)),
          "utf8",
        ),
      ]),
    );
    beforeEach(() => {
      git("init", "-q", "-b", "main");
      git("config", "user.email", "test@example.test");
      git("config", "user.name", "Test");
      git("config", "commit.gpgsign", "false");
      write({
        "package.json": pkgWith(),
        "package-lock.json": BASE_LOCK,
        ...scripts,
      });
      commit("base");
      git("checkout", "-q", "-b", "feature");
    });
    const inPr = (world) => run(world, { argv: ["--base", "main"] });

    it("fails an advisory the pull request adds, at once, without asking GitHub", async () => {
      write({ "package-lock.json": HEAD_LOCK });
      commit("add a vulnerable package");
      const world = fakeWorld({
        audits: {
          [BASE_LOCK]: findings(["lib", B, "high"]),
          [HEAD_LOCK]: findings(
            ["lib", B, "high"],
            ["vulnerable", A, "critical"],
          ),
        },
        advisories: { [B]: { ghsa_id: B, published_at: ago(1).toISOString() } },
      });
      const result = await run(world, { argv: ["--base", "main"] });
      expect(result.code).toBe(1);
      expect(result.err).toContain(`  - vulnerable: ${A} (critical) is new:`);
      expect(result.err).not.toContain(`lib: ${B}`);
      expect(result.out).toContain(
        `Advisory check: vulnerable ${A} (critical): new in this pull request: fails.`,
      );
      expect(result.out).toMatch(
        /Compared with the lockfile on main \(merge base [0-9a-f]{7}\)\.$/,
      );
      expect(world.calls.advisory).toEqual([B]);
    });

    it("only warns about a new advisory on a package both lockfiles have", async () => {
      write({ "package-lock.json": HEAD_LOCK });
      commit("an unrelated upgrade");
      const world = fakeWorld({
        audits: {
          [BASE_LOCK]: findings(["lib", A, "high"]),
          [HEAD_LOCK]: findings(["lib", A, "high"]),
        },
        advisories: { [A]: published(0.5) },
      });
      const result = await inPr(world);
      expect(result.code).toBe(0);
      expect(result.out).toContain(
        `::warning file=package-lock.json::Advisory check: lib: ${A} (high)`,
      );
    });

    it("audits once when the pull request does not change the dependencies", async () => {
      write({ "README.md": "x" });
      commit("docs");
      const world = fakeWorld({ audits: { [BASE_LOCK]: new Map() } });
      expect((await inPr(world)).code).toBe(0);
      expect(world.calls.audit).toHaveLength(1);
    });

    it("counts everything as new against a base without a lockfile", async () => {
      git("checkout", "-q", "main");
      write({ "package-lock.json": null });
      commit("no lockfile");
      git("checkout", "-q", "-b", "feature2");
      write({ "package-lock.json": HEAD_LOCK });
      commit("lockfile");
      const world = fakeWorld({
        audits: { [HEAD_LOCK]: findings(["lib", A, "high"]) },
      });
      const result = await inPr(world);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`lib: ${A} (high) is new`);
      expect(world.calls.audit).toHaveLength(1);
    });

    it("only warns about an acceptance that the advisory database made obsolete", async () => {
      git("checkout", "-q", "main");
      write({
        [ACCEPTANCES]: JSON.stringify({
          advisories: { [A]: acceptance("lib") },
        }),
      });
      commit("accept");
      git("checkout", "-q", "-b", "feature2");
      write({ "package-lock.json": HEAD_LOCK });
      commit("upgrade");
      const world = fakeWorld({
        audits: { [BASE_LOCK]: new Map(), [HEAD_LOCK]: new Map() },
      });
      const result = await inPr(world);
      expect(result.code).toBe(0);
      expect(result.out).toContain("it only warns here; it fails on main.");
    });

    describe("npm overrides", () => {
      const OVERRIDES = { parent: { lib: "2.0.0" } };
      const WITHOUT = JSON.parse(lockWith({ lib: "1.0.0" }));

      it("fails an override that the pull request made unnecessary", async () => {
        git("checkout", "-q", "main");
        write({ "package.json": pkgWith(OVERRIDES) });
        commit("override");
        git("checkout", "-q", "-b", "feature2");
        write({ "package-lock.json": HEAD_LOCK });
        commit("upgrade the parent");
        const world = fakeWorld({
          audits: { [BASE_LOCK]: new Map(), [HEAD_LOCK]: new Map() },
          resolutions: (pkg, lock) =>
            lock === BASE_LOCK
              ? { lockfile: WITHOUT, findings: findings(["lib", A, "high"]) }
              : { lockfile: WITHOUT, findings: new Map() },
        });
        const result = await inPr(world);
        expect(result.code).toBe(1);
        expect(result.err).toContain("this pull request made it unnecessary");
        expect(world.calls.resolve).toHaveLength(2);
        expect(world.calls.released).toEqual([]);
      });

      it("fails an override that the pull request adds without need", async () => {
        write({
          "package.json": pkgWith(OVERRIDES),
          "package-lock.json": HEAD_LOCK,
        });
        commit("override");
        const world = fakeWorld({
          audits: { [BASE_LOCK]: new Map(), [HEAD_LOCK]: new Map() },
          resolutions: () => ({ lockfile: WITHOUT, findings: new Map() }),
        });
        const result = await inPr(world);
        expect(result.code).toBe(1);
        expect(result.err).toContain(
          "this pull request adds one that is not needed",
        );
      });

      it("gives an override that was already unnecessary on the base its grace period", async () => {
        git("checkout", "-q", "main");
        write({ "package.json": pkgWith(OVERRIDES) });
        commit("override");
        git("checkout", "-q", "-b", "feature2");
        write({ "package-lock.json": HEAD_LOCK });
        commit("upgrade");
        const fixed = JSON.parse(lockWith({ lib: "2.1.0" }));
        const world = fakeWorld({
          audits: { [BASE_LOCK]: new Map(), [HEAD_LOCK]: new Map() },
          resolutions: () => ({ lockfile: fixed, findings: new Map() }),
          releases: { "lib@2.1.0": ago(2) },
        });
        const result = await inPr(world);
        expect(result.code).toBe(0);
        expect(result.out).toContain("no longer needed: warns");
      });
    });

    it("compares the deadlines with the base branch's copy of this check, and fails looser ones", async () => {
      git("checkout", "-q", "main");
      write({
        "scripts/check-advisories.mjs": scripts[
          "scripts/check-advisories.mjs"
        ].replace(
          "grace: { high: 14, critical: 3 },",
          "grace: { high: 7, critical: 3 },",
        ),
      });
      commit("shorter");
      git("checkout", "-q", "feature");
      git("merge", "-q", "--no-edit", "main");
      write({
        "scripts/check-advisories.mjs": scripts["scripts/check-advisories.mjs"],
      });
      commit("back to 14 days");
      const world = fakeWorld({ audits: { [BASE_LOCK]: new Map() } });
      const result = await inPr(world);
      expect(result.code).toBe(1);
      expect(result.err).toContain(
        `${SELF}: the grace period for high is 14, but 7 on main.`,
      );
    });

    it("says so when the base branch has no copy of this check yet", async () => {
      git("checkout", "-q", "main");
      write({ "scripts/check-advisories.mjs": null });
      commit("before the check");
      git("checkout", "-q", "-b", "feature2");
      write({
        "scripts/check-advisories.mjs": scripts["scripts/check-advisories.mjs"],
      });
      commit("the check");
      const world = fakeWorld({ audits: { [BASE_LOCK]: new Map() } });
      const result = await run(world, { argv: ["--base", "main"] });
      expect(result.code).toBe(0);
      expect(result.out).toContain(
        `main has no ${SELF} yet, so its deadlines are not compared.`,
      );
    });

    it("fails closed when the base branch's copy has no deadlines", async () => {
      git("checkout", "-q", "main");
      write({
        "scripts/check-advisories.mjs": scripts[
          "scripts/check-advisories.mjs"
        ].replace("export const DEADLINES = {", "const DEADLINES = {"),
      });
      commit("no export");
      git("checkout", "-q", "feature");
      git("merge", "-q", "--no-edit", "main");
      write({
        "scripts/check-advisories.mjs": scripts["scripts/check-advisories.mjs"],
      });
      commit("export again");
      const result = await run(
        fakeWorld({ audits: { [BASE_LOCK]: new Map() } }),
        {
          argv: ["--base", "main"],
        },
      );
      expect(result.code).toBe(1);
      expect(result.err).toContain(
        `${SELF} on main has no DEADLINES to compare this copy's with`,
      );
    });

    it("fails closed when the base cannot be compared with", async () => {
      const result = await run(fakeWorld({}), { argv: ["--base", "nowhere"] });
      expect(result.code).toBe(2);
      expect(result.err).toContain(
        "Advisory check: could not check. Could not compare with nowhere. Is the base fetched, with enough history for a merge base (fetch-depth: 0)?",
      );
    });

    it("fails closed when the base branch's copy cannot be loaded", async () => {
      git("checkout", "-q", "main");
      write({ "scripts/check-advisories.mjs": "throw new Error('broken');\n" });
      commit("broken");
      git("checkout", "-q", "feature");
      git("merge", "-q", "--no-edit", "main");
      write({
        "scripts/check-advisories.mjs": scripts["scripts/check-advisories.mjs"],
      });
      commit("fixed");
      const result = await run(fakeWorld({}), { argv: ["--base", "main"] });
      expect(result.code).toBe(2);
      expect(result.err).toContain("Advisory check: could not check.");
    });
  });
});

describe("the command line", () => {
  it("runs main() when node starts it, and refuses unknown arguments", () => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("./check-advisories.mjs", import.meta.url)),
        "--nope",
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH } },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Unknown argument: --nope");
  });
});
