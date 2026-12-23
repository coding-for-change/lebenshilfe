import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ACCEPTANCE_WARN_DAYS,
  ACCEPTANCES,
  acceptancesOf,
  APP_DIR,
  argumentsOf,
  BASE_WARN_DAYS,
  CheckError,
  checkAcceptances,
  findingsOf,
  isBaseOf,
  isLockfilePackage,
  judge,
  main,
  obsoleteAcceptances,
  OS_PACKAGES,
  osEndOfLife,
  packagesOf,
  POLICY,
  REPORT_ONLY_EVENTS,
  reportOf,
  requireOperatingSystem,
  SECTION,
  summaryOf,
} from "./check-image-scan.mjs";

// Made-up reports in the shape of Trivy's JSON (schema version 2): ids,
// packages, layers and dates are invented.
const BASE_LAYERS = ["sha256:base-1", "sha256:base-2"];
const OWN_LAYERS = ["sha256:own-1"];

function report({
  name = "example/app:test",
  layers = [...BASE_LAYERS, ...OWN_LAYERS],
  os = { Family: "alpine", Name: "3.99.1" },
  created = "2099-03-01T12:00:00Z",
  imageId = "sha256:image",
  results = [],
} = {}) {
  return {
    SchemaVersion: 2,
    ArtifactName: name,
    ArtifactType: "container_image",
    Metadata: {
      OS: os,
      ImageID: imageId,
      DiffIDs: layers,
      ImageConfig: { created },
    },
    Results: results,
  };
}

function vuln({
  id = "CVE-2099-0001",
  pkg = "examplelib",
  version = "1.0.0",
  fixed = "1.0.1",
  path,
  severity = "HIGH",
  published = "2099-03-01T10:00:00Z",
  url,
} = {}) {
  return {
    VulnerabilityID: id,
    PkgName: pkg,
    ...(path === undefined ? {} : { PkgPath: path }),
    InstalledVersion: version,
    ...(fixed === "" ? {} : { FixedVersion: fixed }),
    Severity: severity,
    ...(published === null ? {} : { PublishedDate: published }),
    ...(url === undefined ? {} : { PrimaryURL: url }),
  };
}

const osResult = (...vulns) => ({
  Target: "example (alpine 3.99.1)",
  Class: "os-pkgs",
  Type: "alpine",
  Vulnerabilities: vulns,
});
const nodeResult = (...vulns) => ({
  Target: "Node.js",
  Class: "lang-pkgs",
  Type: "node-pkg",
  Vulnerabilities: vulns,
});

const day = (text) => new Date(`${text}T00:00:00Z`);
/** A finding in an Alpine package. */
const finding = (options) =>
  findingsOf(report({ results: [osResult(vuln(options))] }))[0];
/** A finding in a file outside Alpine's packages. */
const file = (options) =>
  findingsOf(report({ results: [nodeResult(vuln(options))] }))[0];
/** A copy that an npm package bundles: ours. */
const bundled = (options) =>
  file({
    path: "app/node_modules/outer/dist/compiled/examplelib/package.json",
    ...options,
  });
/** A file that the Node image ships outside Alpine's packages. */
const shipped = (options) =>
  file({
    path: "usr/local/lib/node_modules/examplelib/package.json",
    ...options,
  });

const ACCEPTANCE = {
  package: "examplelib",
  reason: "Only reachable through a tool the app never runs.",
  approvedBy: "@example-dev",
  approvedOn: "2099-03-01",
  expires: "2099-05-01",
};

describe("reportOf", () => {
  it("reads a Trivy image report", () => {
    const r = report();
    expect(reportOf(JSON.stringify(r), "image")).toEqual(r);
  });

  it.each([
    ["not JSON", "{", /image report is not valid JSON/],
    [
      "another schema",
      JSON.stringify({ ...report(), SchemaVersion: 1 }),
      /schema version 2/,
    ],
    [
      "not an image",
      JSON.stringify({ ...report(), ArtifactType: "filesystem" }),
      /not about a container image/,
    ],
    [
      "no layers",
      JSON.stringify(report({ layers: [] })),
      /lists no image layers/,
    ],
    ["null", "null", /schema version 2/],
  ])("refuses %s", (_, text, message) => {
    expect(() => reportOf(text, "image")).toThrow(CheckError);
    expect(() => reportOf(text, "image")).toThrow(message);
  });
});

describe("isBaseOf", () => {
  it("accepts a base whose layers start the image", () => {
    expect(isBaseOf(report({ layers: BASE_LAYERS }), report())).toBe(true);
  });

  it.each([
    ["another first layer", ["sha256:other", "sha256:base-2"]],
    ["more layers than the image", [...BASE_LAYERS, ...OWN_LAYERS, "sha256:x"]],
  ])("refuses %s", (_, layers) => {
    expect(isBaseOf(report({ layers }), report())).toBe(false);
  });
});

describe("requireOperatingSystem", () => {
  it("accepts a report with its operating system and a result for its packages, also without findings", () => {
    expect(() =>
      requireOperatingSystem(report({ results: [osResult()] }), "image"),
    ).not.toThrow();
  });

  it.each([
    ["no operating system", report({ os: null, results: [osResult()] })],
    [
      "an operating system with an empty family",
      report({ os: { Family: "", Name: "3.99.1" }, results: [osResult()] }),
    ],
    [
      "an operating system without a family",
      report({ os: { Name: "3.99.1" }, results: [osResult()] }),
    ],
    [
      "no result for the packages of the operating system",
      report({ results: [nodeResult()] }),
    ],
    ["no results at all", { ...report(), Results: undefined }],
  ])("refuses %s", (_, r) => {
    expect(() => requireOperatingSystem(r, "image")).toThrow(CheckError);
  });

  it("says what is missing", () => {
    expect(() => requireOperatingSystem(report({ os: null }), "base")).toThrow(
      /^The base report names no operating system/,
    );
    expect(() => requireOperatingSystem(report(), "image")).toThrow(
      /^The image report has no result for the packages of its alpine 3\.99\.1 \("os-pkgs"\)/,
    );
    expect(() =>
      requireOperatingSystem(report({ os: { Family: "alpine" } }), "image"),
    ).toThrow(/packages of its alpine \("os-pkgs"\)/);
  });
});

describe("findingsOf", () => {
  it("lists every vulnerability with its package, place and day of publication", () => {
    const r = report({
      results: [
        osResult(vuln({ url: "https://example.org/CVE-2099-0001" })),
        { Target: "empty", Class: "lang-pkgs", Type: "node-pkg" },
        nodeResult(
          vuln({
            id: "GHSA-aaaa-bbbb-cccc",
            pkg: "left-pad-ish",
            path: "app/node_modules/left-pad-ish/package.json",
            fixed: "",
            published: "not a date",
            severity: "CRITICAL",
          }),
        ),
      ],
    });
    expect(findingsOf(r)).toEqual([
      {
        id: "CVE-2099-0001",
        package: "examplelib",
        version: "1.0.0",
        fixedVersion: "1.0.1",
        path: "",
        severity: "HIGH",
        published: day("2099-03-01"),
        url: "https://example.org/CVE-2099-0001",
        os: true,
      },
      {
        id: "GHSA-aaaa-bbbb-cccc",
        package: "left-pad-ish",
        version: "1.0.0",
        fixedVersion: "",
        path: "app/node_modules/left-pad-ish/package.json",
        severity: "CRITICAL",
        published: null,
        url: "",
        os: false,
      },
    ]);
    expect(OS_PACKAGES).toBe("os-pkgs");
  });

  it("copes with a report without results and with missing fields", () => {
    expect(findingsOf({ ...report(), Results: undefined })).toEqual([]);
    const [f] = findingsOf(
      report({
        results: [osResult({ VulnerabilityID: "CVE-2099-0002", PkgName: "x" })],
      }),
    );
    expect(f).toMatchObject({
      version: "",
      fixedVersion: "",
      path: "",
      severity: "UNKNOWN",
      published: null,
    });
  });
});

describe("isLockfilePackage", () => {
  const lock = {
    packages: {
      "": { name: "app" },
      "node_modules/examplelib": { version: "1.0.0" },
      "node_modules/outer/node_modules/examplelib": { version: "0.9.0" },
    },
  };
  const at = (path, version = "1.0.0") => ({ ...finding({}), path, version });

  it("matches a package at the same place in the same version", () => {
    expect(APP_DIR).toBe("app/");
    expect(
      isLockfilePackage(at("app/node_modules/examplelib/package.json"), lock),
    ).toBe(true);
    expect(
      isLockfilePackage(
        at(
          "app/node_modules/outer/node_modules/examplelib/package.json",
          "0.9.0",
        ),
        lock,
      ),
    ).toBe(true);
  });

  it.each([
    ["another version", "app/node_modules/examplelib/package.json", "1.0.1"],
    [
      "a copy bundled inside a package",
      "app/node_modules/outer/dist/compiled/examplelib/package.json",
      "1.0.0",
    ],
    [
      "a package outside the app",
      "usr/local/lib/node_modules/examplelib/package.json",
      "1.0.0",
    ],
    ["an OS package", "", "1.0.0"],
    ["a path without package.json", "app/node_modules/examplelib", "1.0.0"],
  ])("does not match %s", (_, path, version) => {
    expect(isLockfilePackage(at(path, version), lock)).toBe(false);
  });

  it("matches nothing without a lockfile", () => {
    expect(
      isLockfilePackage(at("app/node_modules/examplelib/package.json"), null),
    ).toBe(false);
  });
});

describe("acceptancesOf and packagesOf", () => {
  it("reads the image section, and nothing without the file or the section", () => {
    expect(acceptancesOf(null)).toEqual({});
    expect(acceptancesOf(JSON.stringify({ advisories: { x: 1 } }))).toEqual({});
    expect(
      acceptancesOf(
        JSON.stringify({ [SECTION]: { "CVE-2099-0001": ACCEPTANCE } }),
      ),
    ).toEqual({ "CVE-2099-0001": ACCEPTANCE });
  });

  it.each([
    ["not JSON", "{", /not valid JSON/],
    ["a list", JSON.stringify({ image: [] }), /must be an object/],
  ])("refuses %s", (_, text, message) => {
    expect(() => acceptancesOf(text)).toThrow(message);
  });

  it.each([
    [{ package: "a" }, ["a"]],
    [{ packages: ["a", "b"] }, ["a", "b"]],
    [{ package: "a", packages: ["b"] }, null],
    [{}, null],
    [{ package: " " }, null],
    [{ packages: [] }, null],
    [{ packages: ["a", "a"] }, null],
    [{ packages: "a" }, null],
  ])("packagesOf(%j) is %j", (entry, expected) => {
    expect(packagesOf(entry)).toEqual(expected);
  });
});

describe("checkAcceptances", () => {
  const today = day("2099-03-10");
  const check = (entries, pullRequest = false) =>
    checkAcceptances(entries, today, { pullRequest });

  it("accepts a well-formed entry", () => {
    expect(check({ "CVE-2099-0001": ACCEPTANCE })).toEqual({
      problems: [],
      warnings: [],
      valid: new Set(["CVE-2099-0001"]),
    });
    expect(check({ "GHSA-abcd-2345-wxyz": ACCEPTANCE }).valid).toEqual(
      new Set(["GHSA-abcd-2345-wxyz"]),
    );
  });

  it.each([
    [
      "an id that is no CVE or GHSA id",
      "ALPINE-1",
      ACCEPTANCE,
      /no CVE or GHSA id/,
    ],
    ["an entry that is no object", "CVE-2099-0001", "yes", /must be an object/],
    ["a list", "CVE-2099-0001", [], /must be an object/],
    [
      "an unknown key",
      "CVE-2099-0001",
      { ...ACCEPTANCE, until: "x" },
      /unknown keys \(until\)/,
    ],
    [
      "no package",
      "CVE-2099-0001",
      { ...ACCEPTANCE, package: undefined },
      /must name its package/,
    ],
    [
      "a short reason",
      "CVE-2099-0001",
      { ...ACCEPTANCE, reason: "fine" },
      /"reason" must say/,
    ],
    [
      "no login",
      "CVE-2099-0001",
      { ...ACCEPTANCE, approvedBy: "example-dev" },
      /"approvedBy"/,
    ],
    [
      "no approval day",
      "CVE-2099-0001",
      { ...ACCEPTANCE, approvedOn: "2099-02-30" },
      /"approvedOn" must be a date/,
    ],
    [
      "an approval in the future",
      "CVE-2099-0001",
      { ...ACCEPTANCE, approvedOn: "2099-03-11" },
      /is in the future/,
    ],
    [
      "no expiry",
      "CVE-2099-0001",
      { ...ACCEPTANCE, expires: "soon" },
      /"expires" must be a date/,
    ],
    [
      "an expiry before the approval",
      "CVE-2099-0001",
      { ...ACCEPTANCE, expires: "2099-03-01" },
      /must come after/,
    ],
    [
      "more than 90 days",
      "CVE-2099-0001",
      { ...ACCEPTANCE, expires: "2099-05-31" },
      /at most 90 days .* it is 91/,
    ],
  ])("fails %s, in a pull request too", (_, id, entry, message) => {
    const cleaned =
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? Object.fromEntries(
            Object.entries(entry).filter(([, v]) => v !== undefined),
          )
        : entry;
    for (const pullRequest of [false, true]) {
      const result = check({ [id]: cleaned }, pullRequest);
      expect(result.problems).toEqual([expect.stringMatching(message)]);
      expect(result.valid.size).toBe(0);
    }
  });

  it("allows exactly 90 days", () => {
    expect(
      check({ "CVE-2099-0001": { ...ACCEPTANCE, expires: "2099-05-30" } })
        .problems,
    ).toEqual([]);
    expect(POLICY.acceptanceDays).toBe(90);
  });

  it("fails an expired entry on main and warns in a pull request", () => {
    const entries = {
      "CVE-2099-0001": { ...ACCEPTANCE, expires: "2099-03-09" },
    };
    expect(check(entries)).toEqual({
      problems: [expect.stringMatching(/expired on 2099-03-09/)],
      warnings: [],
      valid: new Set(),
    });
    expect(check(entries, true)).toEqual({
      problems: [],
      warnings: [expect.stringMatching(/expired on 2099-03-09/)],
      valid: new Set(),
    });
  });

  it("warns when an entry expires soon, and is valid through its last day", () => {
    expect(ACCEPTANCE_WARN_DAYS).toBe(14);
    const soon = check({
      "CVE-2099-0001": { ...ACCEPTANCE, expires: "2099-03-24" },
    });
    expect(soon.warnings).toEqual([
      expect.stringMatching(/expires on 2099-03-24 \(in 14 days\)/),
    ]);
    const later = check({
      "CVE-2099-0001": { ...ACCEPTANCE, expires: "2099-03-25" },
    });
    expect(later.warnings).toEqual([]);
    const last = check({
      "CVE-2099-0001": { ...ACCEPTANCE, expires: "2099-03-10" },
    });
    expect(last.valid).toEqual(new Set(["CVE-2099-0001"]));
    expect(last.warnings).toEqual([expect.stringMatching(/\(today\)/)]);
    const tomorrow = check({
      "CVE-2099-0001": { ...ACCEPTANCE, expires: "2099-03-11" },
    });
    expect(tomorrow.warnings).toEqual([expect.stringMatching(/\(in 1 day\)/)]);
  });
});

describe("obsoleteAcceptances", () => {
  const entries = {
    "CVE-2099-0001": {
      ...ACCEPTANCE,
      packages: ["examplelib", "otherlib"],
      package: undefined,
    },
  };
  delete entries["CVE-2099-0001"].package;
  const valid = new Set(["CVE-2099-0001"]);

  it("passes an entry whose findings are all there", () => {
    const counted = [finding({}), finding({ pkg: "otherlib" })];
    expect(
      obsoleteAcceptances({ entries, valid, counted, pullRequest: false }),
    ).toEqual({
      problems: [],
      warnings: [],
    });
  });

  it("fails on main and warns in a pull request when a named package has the finding no more", () => {
    const counted = [finding({})];
    const onMain = obsoleteAcceptances({
      entries,
      valid,
      counted,
      pullRequest: false,
    });
    expect(onMain.problems).toEqual([
      expect.stringMatching(/no longer needed: .* in otherlib/),
    ]);
    const inPr = obsoleteAcceptances({
      entries,
      valid,
      counted,
      pullRequest: true,
    });
    expect(inPr).toEqual({ problems: [], warnings: onMain.problems });
  });
});

describe("judge", () => {
  const today = day("2099-03-10");
  const lock = {
    packages: { "node_modules/examplelib": { version: "1.0.0" } },
  };
  const run = ({
    image,
    base = [],
    upstream = base,
    pullRequest = false,
    entries = {},
    upstreamBuilt = day("2099-03-05"),
    now = today,
  }) =>
    judge({
      image,
      base,
      upstream,
      upstreamBuilt,
      lock,
      entries,
      valid: new Set(Object.keys(entries)),
      today: now,
      pullRequest,
    });

  it("counts only high and critical findings, and the others by severity", () => {
    const result = run({
      image: [
        finding({ severity: "MEDIUM" }),
        finding({ severity: "LOW" }),
        finding({ severity: "MEDIUM", id: "CVE-2099-0009" }),
      ],
    });
    expect(result.rows).toEqual([]);
    expect(result.other).toEqual({ MEDIUM: 2, LOW: 1 });
  });

  describe("ours", () => {
    it("warns within the grace period and fails after it, in a pull request too", () => {
      expect(POLICY.grace).toEqual({ HIGH: 14, CRITICAL: 3 });
      const high = bundled({ published: "2099-02-24T23:00:00Z" });
      for (const pullRequest of [false, true]) {
        const within = run({ image: [high], pullRequest });
        expect(within.rows[0]).toMatchObject({
          origin: "ours",
          verdict: "warn",
          state:
            "fix it by 2099-03-10: upgrade or remove the package, or ask the developer to accept it.",
        });
        expect(within.warnings).toEqual([
          expect.stringMatching(
            /^CVE-2099-0001 in examplelib 1.0.0 \(app\/node_modules\/outer\/dist\/compiled\/examplelib\) \(ours\): fix it by/,
          ),
        ]);
        const after = run({
          image: [high],
          pullRequest,
          now: day("2099-03-11"),
        });
        expect(after.rows[0]).toMatchObject({
          verdict: "fail",
          state: expect.stringMatching(
            /^overdue since 2099-03-10: upgrade or remove/,
          ),
        });
        expect(after.problems).toHaveLength(1);
      }
      const critical = bundled({
        severity: "CRITICAL",
        published: "2099-03-07T08:00:00Z",
      });
      expect(run({ image: [critical] }).rows[0].verdict).toBe("warn");
      expect(
        run({ image: [critical], now: day("2099-03-11") }).rows[0].verdict,
      ).toBe("fail");
    });

    it("fails without a fixed version too once its grace period is over, as the npm audit does", () => {
      const unfixed = bundled({ fixed: "", published: "2099-02-24T23:00:00Z" });
      for (const pullRequest of [false, true]) {
        expect(run({ image: [unfixed], pullRequest }).rows[0]).toMatchObject({
          origin: "ours",
          verdict: "warn",
          state:
            "fix it by 2099-03-10: there is no fixed version: remove the package, or ask the developer to accept it.",
        });
        const after = run({
          image: [unfixed],
          pullRequest,
          now: day("2099-03-11"),
        });
        expect(after.rows[0]).toMatchObject({
          verdict: "fail",
          state: expect.stringMatching(
            /^overdue since 2099-03-10: there is no fixed version/,
          ),
        });
        expect(after.problems).toHaveLength(1);
      }
    });

    it("fails a finding without a publication date at once", () => {
      const row = run({
        image: [bundled({ published: null })],
        pullRequest: true,
      }).rows[0];
      expect(row).toMatchObject({
        origin: "ours",
        verdict: "fail",
        state: expect.stringMatching(/no publication date/),
      });
    });

    it("counts an Alpine package our Dockerfile adds, which Alpine has not fixed, as ours", () => {
      const added = finding({
        pkg: "addedlib",
        fixed: "",
        published: "2099-01-01T00:00:00Z",
      });
      expect(
        run({ image: [added], base: [finding({})], pullRequest: true }).rows[0],
      ).toMatchObject({
        origin: "ours",
        verdict: "fail",
        state: expect.stringMatching(/there is no fixed version/),
      });
    });

    it("counts a file in another version than the base image's as ours", () => {
      const own = shipped({
        version: "1.0.2",
        published: "2099-03-09T00:00:00Z",
      });
      expect(
        run({ image: [own], base: [shipped({ version: "1.0.0" })] }).rows[0]
          .origin,
      ).toBe("ours");
    });
  });

  it("only lists a package of the lockfile: the dependency audit judges it", () => {
    const npm = file({
      path: "app/node_modules/examplelib/package.json",
      published: "2090-01-01T00:00:00Z",
    });
    const result = run({ image: [npm] });
    expect(result.rows[0]).toMatchObject({
      origin: "npm dependency",
      verdict: "list",
    });
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  describe("Alpine packages", () => {
    const old = finding({ published: "2098-01-01T00:00:00Z" });
    const MISSING =
      "Alpine lists a fix (1.0.1) that its mirror did not serve when this image was built";

    it("come from the base image when it has the same finding in a package of that name, whatever the version", () => {
      const pinned = finding({ version: "1.0.0-r9", fixed: "1.0.0-r14" });
      const upgraded = finding({ version: "1.0.0-r13", fixed: "1.0.0-r14" });
      expect(
        run({ image: [upgraded], base: [pinned], pullRequest: true }).rows[0],
      ).toMatchObject({ origin: "base image", verdict: "warn" });
      const otherFinding = finding({
        id: "CVE-2099-0002",
        version: "1.0.0-r13",
      });
      expect(
        run({ image: [otherFinding], base: [pinned], pullRequest: true })
          .rows[0].origin,
      ).toBe("ours");
      const sameNameAsAFile = shipped({ pkg: "examplelib" });
      expect(
        run({ image: [upgraded], base: [sameNameAsAFile], pullRequest: true })
          .rows[0].origin,
      ).toBe("ours");
    });

    it("never fail a pull request on a fix that the build could not install, whatever their age or origin", () => {
      const added = finding({
        pkg: "addedlib",
        published: "2090-01-01T00:00:00Z",
      });
      const undated = finding({ published: null });
      for (const [f, base, origin] of [
        [old, [old], "base image"],
        [added, [], "ours"],
        [undated, [undated], "base image"],
      ]) {
        const result = run({
          image: [f],
          base,
          upstream: [],
          pullRequest: true,
          now: day("2099-12-31"),
        });
        expect(result.rows[0]).toMatchObject({
          origin,
          verdict: "warn",
          state: `${MISSING}; the next build installs it.`,
        });
        expect(result.problems).toEqual([]);
      }
    });

    it("elsewhere, warn until the grace period after publication is over, then fail", () => {
      const high = finding({ published: "2099-02-24T23:00:00Z" });
      const at = (now, f = high) =>
        run({ image: [f], base: [f], now: day(now) }).rows[0];
      expect(at("2099-03-10")).toMatchObject({
        verdict: "warn",
        state: `${MISSING}; the next build installs it. It fails if it is still here after 2099-03-10.`,
      });
      expect(at("2099-03-11")).toMatchObject({
        verdict: "fail",
        state: expect.stringMatching(
          /its deadline \(2099-03-10\) has passed\. Run the workflow again; if the fix is still missing, check that the Dockerfile's last stage still runs `apk upgrade`, or ask the developer to accept the finding until a date\.$/,
        ),
      });
      const critical = finding({
        severity: "CRITICAL",
        published: "2099-03-07T08:00:00Z",
      });
      expect(at("2099-03-10", critical).verdict).toBe("warn");
      expect(at("2099-03-11", critical).verdict).toBe("fail");
    });

    it("elsewhere, fail one without a publication date", () => {
      const undated = finding({ published: null });
      expect(run({ image: [undated], base: [undated] }).rows[0]).toMatchObject({
        verdict: "fail",
        state: expect.stringMatching(/no publication date/),
      });
    });

    it("do not ask for the digest update when the tag's image has no such finding: the build upgrades them anyway", () => {
      const result = run({
        image: [old],
        base: [old],
        upstream: [],
        now: day("2098-01-05"),
      });
      expect(result.rows[0]).toMatchObject({
        verdict: "warn",
        state: expect.stringMatching(/^Alpine lists a fix/),
      });
    });

    it("only list one of the base image without a fixed version, also long after", () => {
      const unfixed = finding({ fixed: "", published: "2090-01-01T00:00:00Z" });
      const upgraded = { ...unfixed, version: "1.0.0-r2" };
      for (const pullRequest of [false, true]) {
        expect(
          run({ image: [upgraded], base: [unfixed], pullRequest }).rows[0],
        ).toMatchObject({
          origin: "base image",
          verdict: "list",
          state: "Alpine has no fix yet; there is nothing to install.",
        });
      }
    });
  });

  describe("other files of the base image", () => {
    const old = shipped({ published: "2098-01-01T00:00:00Z" });

    it("never fail a pull request", () => {
      const waiting = run({ image: [old], base: [old], pullRequest: true });
      expect(waiting.rows[0]).toMatchObject({
        origin: "base image",
        verdict: "list",
        state: expect.stringMatching(
          /waiting for a Node image with the fix.*decision due 2098-04-01/,
        ),
      });
      const fixedUpstream = run({
        image: [old],
        base: [old],
        upstream: [],
        pullRequest: true,
        now: day("2099-12-31"),
      });
      expect(fixedUpstream.rows[0]).toMatchObject({
        verdict: "warn",
        state: expect.stringMatching(
          /no longer has it: merge Dependabot's digest update/,
        ),
      });
      const undated = shipped({ published: null });
      expect(
        run({ image: [undated], base: [undated], pullRequest: true }).rows[0]
          .verdict,
      ).toBe("list");
      for (const result of [waiting, fixedUpstream])
        expect(result.problems).toEqual([]);
    });

    it("elsewhere, wait for the Node image until the decision is due, warning in the last days", () => {
      expect(POLICY.baseImageWait).toEqual({ HIGH: 90, CRITICAL: 30 });
      expect(BASE_WARN_DAYS).toBe(14);
      const high = shipped({ published: "2099-01-01T05:00:00Z" });
      const at = (now) =>
        run({ image: [high], base: [high], now: day(now) }).rows[0];
      expect(at("2099-03-17")).toMatchObject({
        verdict: "list",
        state: expect.stringMatching(/decision due 2099-04-01/),
      });
      expect(at("2099-03-18").verdict).toBe("warn");
      expect(at("2099-04-01").verdict).toBe("warn");
      expect(at("2099-04-02")).toMatchObject({
        verdict: "fail",
        state: expect.stringMatching(
          /the decision was due on 2099-04-01: ask the developer to accept it/,
        ),
      });
      const critical = shipped({
        severity: "CRITICAL",
        published: "2099-01-01T05:00:00Z",
      });
      expect(
        run({ image: [critical], base: [critical], now: day("2099-02-01") })
          .rows[0].verdict,
      ).toBe("fail");
    });

    it("elsewhere, fail one without a publication date that has a fix", () => {
      const undated = shipped({ published: null });
      expect(run({ image: [undated], base: [undated] }).rows[0]).toMatchObject({
        verdict: "fail",
        state: expect.stringMatching(/no publication date/),
      });
    });

    it("only list one that has no fixed version, also long after", () => {
      const unfixed = shipped({ fixed: "", published: "2090-01-01T00:00:00Z" });
      expect(run({ image: [unfixed], base: [unfixed] }).rows[0]).toMatchObject({
        verdict: "list",
        state: "no fixed version yet; nothing to do.",
      });
    });

    it("elsewhere, ask for the digest update once the tag's image fixes it, and fail a week after that image was built", () => {
      expect(POLICY.pinUpdateDays).toBe(7);
      const fixedUpstream = (now, upstreamBuilt = day("2099-03-05")) =>
        run({
          image: [old],
          base: [old],
          upstream: [],
          upstreamBuilt,
          now: day(now),
        }).rows[0];
      expect(fixedUpstream("2099-03-12")).toMatchObject({
        verdict: "warn",
        state: expect.stringMatching(/by 2099-03-12\.$/),
      });
      expect(fixedUpstream("2099-03-13")).toMatchObject({
        verdict: "fail",
        state: expect.stringMatching(/overdue since 2099-03-12/),
      });
      expect(fixedUpstream("2099-03-06", null)).toMatchObject({
        verdict: "fail",
        state: expect.stringMatching(/no build date/),
      });
    });

    it("match the tag's image by id, package and place, not by version", () => {
      const pinned = shipped({ version: "1.0.0" });
      const today_ = shipped({ version: "1.0.0-r1" });
      expect(
        run({
          image: [pinned],
          base: [pinned],
          upstream: [today_],
          pullRequest: true,
        }).rows[0].state,
      ).toMatch(/waiting/);
    });
  });

  it("passes an accepted finding, whatever its origin", () => {
    const entries = { "CVE-2099-0001": ACCEPTANCE };
    const overdue = bundled({ published: "2090-01-01T00:00:00Z" });
    const alpine = finding({ published: "2090-01-01T00:00:00Z" });
    const npm = file({
      path: "app/node_modules/examplelib/package.json",
      published: "2090-01-01T00:00:00Z",
    });
    for (const [f, base, origin] of [
      [overdue, [], "ours"],
      [alpine, [alpine], "base image"],
      [npm, [], "npm dependency"],
    ]) {
      const result = run({ image: [f], base, entries });
      expect(result.rows[0]).toMatchObject({
        origin,
        verdict: "list",
        state: "accepted until 2099-05-01",
      });
      expect(result.problems).toEqual([]);
    }
    const otherPackage = bundled({
      pkg: "otherlib",
      published: "2090-01-01T00:00:00Z",
    });
    expect(run({ image: [otherPackage], entries }).rows[0].verdict).toBe(
      "fail",
    );
  });
});

describe("osEndOfLife", () => {
  it("warns in a pull request and fails on main when the OS is past its end of life", () => {
    const eol = report({ os: { Family: "alpine", Name: "3.1.0", EOSL: true } });
    expect(osEndOfLife(eol, true)).toEqual({
      problems: [],
      warnings: [expect.stringMatching(/alpine 3.1.0 is past its end of life/)],
    });
    expect(osEndOfLife(eol, false).problems).toHaveLength(1);
    expect(osEndOfLife(report(), false)).toEqual({
      problems: [],
      warnings: [],
    });
    expect(osEndOfLife({ Metadata: {} }, false)).toEqual({
      problems: [],
      warnings: [],
    });
  });
});

describe("summaryOf", () => {
  it("lists each counted finding with its verdict, the other severities, fails and warnings", () => {
    const f = finding({ url: "https://example.org/CVE-2099-0001" });
    const text = summaryOf({
      rows: [
        {
          finding: f,
          origin: "ours",
          verdict: "warn",
          state: "fix it by 2099-03-15.",
        },
        {
          finding: {
            ...finding({ fixed: "", path: "app/node_modules/x/package.json" }),
            id: "CVE-2099-0002",
          },
          origin: "npm dependency",
          verdict: "list",
          state: "judged elsewhere",
        },
      ],
      other: { MEDIUM: 2 },
      problems: ["a problem"],
      warnings: ["a warning"],
      note: "A note.",
    });
    expect(text).toContain("## Container image scan\n\nA note.\n");
    expect(text).toContain(
      "| [CVE-2099-0001](https://example.org/CVE-2099-0001) | examplelib 1.0.0, fixed in 1.0.1 | high | ours | ⚠️ warns: fix it by 2099-03-15. |",
    );
    expect(text).toContain(
      "| CVE-2099-0002 | examplelib 1.0.0 (app/node_modules/x) | high | npm dependency | listed: judged elsewhere |",
    );
    expect(text).toContain("Not judged: 2 medium.");
    expect(text).toContain("### Fails\n\n- a problem\n");
    expect(text).toContain("### Warnings\n\n- a warning\n");
  });

  it("says what would fail when the run only reports", () => {
    const text = summaryOf({
      rows: [
        {
          finding: finding({}),
          origin: "base image",
          verdict: "fail",
          state: "overdue.",
        },
      ],
      other: {},
      problems: ["a problem"],
      warnings: [],
      note: "N.",
      reportOnly: true,
    });
    expect(text).toContain("| base image | ❌ would fail: overdue. |");
    expect(text).toContain(
      "### Would fail the weekly run (a push to main only reports)\n\n- a problem\n",
    );
    expect(text).not.toContain("### Fails");
  });

  it("says when there is no high or critical finding", () => {
    const text = summaryOf({
      rows: [],
      other: {},
      problems: [],
      warnings: [],
      note: "N.",
    });
    expect(text).toBe(
      "## Container image scan\n\nN.\n\nNo high or critical finding in the image.\n\n",
    );
  });
});

describe("argumentsOf", () => {
  it("reads the three reports, also written with =", () => {
    expect(
      argumentsOf([
        "--image-report",
        "a.json",
        "--base-report=b.json",
        "--upstream-report",
        "c.json",
      ]),
    ).toEqual({
      image: "a.json",
      base: "b.json",
      upstream: "c.json",
    });
  });

  it.each([
    [["--image", "a"], /Unknown argument: --image/],
    [["--image-report"], /--image-report needs a file/],
    [["--image-report", "--base-report", "b"], /--image-report needs a file/],
    [["--image-report", "a"], /Missing: --base-report, --upstream-report/],
  ])("refuses %j", (argv, message) => {
    expect(() => argumentsOf(argv)).toThrow(message);
  });
});

describe("main", () => {
  let dir;
  let out;
  const log = (line) => out.push(line);
  const ARGS = [
    "--image-report",
    "image.json",
    "--base-report",
    "base.json",
    "--upstream-report",
    "upstream.json",
  ];
  const NOW = new Date("2099-03-10T08:00:00Z");

  const write = (file, value) =>
    writeFileSync(
      join(dir, file),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const run = (env = { GITHUB_EVENT_NAME: "pull_request" }, argv = ARGS) =>
    main({ cwd: dir, now: NOW, log, error: log, argv, env });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "image-scan-"));
    out = [];
    write("package-lock.json", {
      packages: { "node_modules/examplelib": { version: "1.0.0" } },
    });
    const waiting = vuln({ published: "2099-01-01T00:00:00Z" });
    write(
      "image.json",
      report({
        results: [
          osResult(waiting, vuln({ id: "CVE-2099-0005", severity: "MEDIUM" })),
        ],
      }),
    );
    write(
      "base.json",
      report({
        name: "example/base@sha256:1",
        layers: BASE_LAYERS,
        imageId: "sha256:base",
        results: [osResult(waiting)],
      }),
    );
    write(
      "upstream.json",
      report({
        name: "example/base:1",
        layers: BASE_LAYERS,
        imageId: "sha256:base",
        results: [osResult(waiting)],
      }),
    );
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("passes a pull request on an Alpine fix that the build could not install, and writes the summary", () => {
    const summary = join(dir, "summary.md");
    expect(
      run({ GITHUB_EVENT_NAME: "pull_request", GITHUB_STEP_SUMMARY: summary }),
    ).toBe(0);
    expect(out).toContainEqual(
      "::warning title=Image scan::CVE-2099-0001 in examplelib 1.0.0 (base image): Alpine lists a fix (1.0.1) that its mirror did not serve when this image was built; the next build installs it.",
    );
    expect(out.at(-1)).toMatch(
      /^Image scan: 1 high or critical finding \(0 failing, 1 warning, 0 listed\)\. alpine 3\.99\.1, from example\/base@sha256:1; the tag names the same image today\. A pull request: what waits for Alpine's mirror or a Node image only warns here\.$/,
    );
    const text = readFileSync(summary, "utf8");
    expect(text).toContain(
      "| CVE-2099-0001 | examplelib 1.0.0, fixed in 1.0.1 | high | base image | ⚠️ warns: Alpine lists a fix (1.0.1)",
    );
    expect(text).toContain("Not judged: 1 medium.");
  });

  it("fails a pull request on a finding of ours past its grace period", () => {
    write(
      "image.json",
      report({
        results: [
          osResult(),
          nodeResult(
            vuln({
              path: "app/node_modules/outer/dist/compiled/examplelib/package.json",
              published: "2099-02-01T00:00:00Z",
            }),
          ),
        ],
      }),
    );
    const summary = join(dir, "summary.md");
    expect(
      run({ GITHUB_EVENT_NAME: "pull_request", GITHUB_STEP_SUMMARY: summary }),
    ).toBe(1);
    expect(out).toContainEqual(
      expect.stringMatching(
        /^::error title=Image scan::CVE-2099-0001 in examplelib 1\.0\.0 \(app\/node_modules\/outer\/dist\/compiled\/examplelib\) \(ours\): overdue since 2099-02-15/,
      ),
    );
    expect(out).not.toContainEqual(expect.stringMatching(/would fail/));
    expect(out.at(-1)).toMatch(/^Image scan failed: 1 problem/);
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("| ours | ❌ fails: overdue since 2099-02-15");
    expect(text).toContain("### Fails\n\n- CVE-2099-0001 in examplelib");
  });

  it.each(["schedule", "workflow_dispatch", ""])(
    "fails a run started by %j once the Alpine fix is past its deadline",
    (event) => {
      expect(run({ GITHUB_EVENT_NAME: event })).toBe(1);
      expect(out).toContainEqual(
        expect.stringMatching(
          /^::error title=Image scan::CVE-2099-0001 in examplelib 1\.0\.0 \(base image\): Alpine lists a fix \(1\.0\.1\) .*its deadline \(2099-01-15\) has passed/,
        ),
      );
      expect(out.at(-1)).toMatch(/^Image scan failed: 1 problem/);
    },
  );

  it("only reports on a push to main what would fail the weekly run", () => {
    expect(REPORT_ONLY_EVENTS).toEqual(["push"]);
    const summary = join(dir, "summary.md");
    expect(
      run({ GITHUB_EVENT_NAME: "push", GITHUB_STEP_SUMMARY: summary }),
    ).toBe(0);
    expect(out).toContainEqual(
      expect.stringMatching(
        /^::warning title=Image scan, would fail the weekly run::CVE-2099-0001 in examplelib 1\.0\.0 \(base image\): Alpine lists a fix/,
      ),
    );
    expect(out).not.toContainEqual(expect.stringMatching(/^::error/));
    expect(out).toContainEqual(
      expect.stringMatching(
        /A push to main: it reports what would fail and does not fail \(REPORT_ONLY_EVENTS in scripts\/check-image-scan\.mjs\); the weekly run fails on it\.$/,
      ),
    );
    expect(out.at(-1)).toBe(
      "Image scan: 1 problem that would fail the weekly run (see above); a push to main only reports them.",
    );
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("| base image | ❌ would fail: Alpine lists a fix");
    expect(text).toContain(
      "### Would fail the weekly run (a push to main only reports)",
    );
  });

  it("still stops a push to main with exit code 2 when it cannot check", () => {
    rmSync(join(dir, "image.json"));
    expect(run({ GITHUB_EVENT_NAME: "push" })).toBe(2);
  });

  it("judges a run without an event, such as one by hand on a laptop, as the weekly run", () => {
    expect(run({})).toBe(1);
    expect(out).toContainEqual(
      expect.stringMatching(/The weekly or a manual run: what is past/),
    );
  });

  it("tells when the tag names a newer image, and warns about the digest update", () => {
    const shippedFile = vuln({
      path: "usr/local/lib/node_modules/examplelib/package.json",
      published: "2099-03-01T00:00:00Z",
    });
    write(
      "image.json",
      report({ results: [osResult(), nodeResult(shippedFile)] }),
    );
    write(
      "base.json",
      report({
        name: "example/base@sha256:1",
        layers: BASE_LAYERS,
        imageId: "sha256:base",
        results: [osResult(), nodeResult(shippedFile)],
      }),
    );
    write(
      "upstream.json",
      report({
        name: "example/base:1",
        layers: ["sha256:new"],
        imageId: "sha256:new",
        created: "2099-03-08T00:00:00Z",
        results: [],
      }),
    );
    expect(run({ GITHUB_EVENT_NAME: "push" })).toBe(0);
    expect(out).toContainEqual(
      expect.stringMatching(
        /^::warning title=Image scan::.*merge Dependabot's digest update of the Dockerfile by 2099-03-15/,
      ),
    );
    expect(out.at(-1)).toMatch(
      /the tag names a newer image today \(example\/base:1, built 2099-03-08T00:00:00Z\)\. A push to main/,
    );
  });

  it("reads acceptances and fails an obsolete one on main", () => {
    mkdirSync(join(dir, ".github"));
    write(ACCEPTANCES, {
      advisories: {},
      [SECTION]: { "CVE-2099-0001": ACCEPTANCE, "CVE-2099-0002": ACCEPTANCE },
    });
    expect(run({ GITHUB_EVENT_NAME: "schedule" })).toBe(1);
    expect(out).toContainEqual(
      expect.stringMatching(
        /::error title=Image scan::.*"CVE-2099-0002" is no longer needed/,
      ),
    );
    expect(out).toContainEqual(expect.stringMatching(/1 listed/));
    out = [];
    expect(run()).toBe(0);
    expect(out).toContainEqual(
      expect.stringMatching(
        /::warning title=Image scan::.*"CVE-2099-0002" is no longer needed/,
      ),
    );
  });

  it("fails on main when the OS is past its end of life", () => {
    write(
      "image.json",
      report({
        os: { Family: "alpine", Name: "3.1.0", EOSL: true },
        results: [osResult()],
      }),
    );
    expect(run({ GITHUB_EVENT_NAME: "schedule" })).toBe(1);
    expect(out).toContainEqual(
      expect.stringMatching(
        /::error title=Image scan::The image's alpine 3.1.0 is past its end of life/,
      ),
    );
    out = [];
    expect(run()).toBe(0);
    expect(out).toContainEqual(
      "Image scan: 0 high or critical findings (0 failing, 0 warning, 0 listed). alpine 3.1.0, from example/base@sha256:1; the tag names the same image today. A pull request: what waits for Alpine's mirror or a Node image only warns here.",
    );
  });

  it.each([
    [
      "a missing argument",
      () => {},
      ARGS.slice(0, 4),
      /Missing: --upstream-report/,
    ],
    [
      "a report that cannot be read",
      () => rmSync(join(dir, "base.json")),
      ARGS,
      /The base report base.json cannot be read \(ENOENT\)/,
    ],
    [
      "a report that is no image report",
      () => write("upstream.json", "[]"),
      ARGS,
      /The upstream report is not a Trivy JSON report/,
    ],
    [
      "an image report without its operating system",
      () => write("image.json", report({ os: null, results: [osResult()] })),
      ARGS,
      /The image report names no operating system/,
    ],
    [
      "an image report without a result for the OS packages",
      () => write("image.json", report({ results: [nodeResult()] })),
      ARGS,
      /The image report has no result for the packages/,
    ],
    [
      "a base report without its operating system",
      () =>
        write(
          "base.json",
          report({ os: null, layers: BASE_LAYERS, results: [osResult()] }),
        ),
      ARGS,
      /The base report names no operating system/,
    ],
    [
      "a base that is not the image's",
      () =>
        write(
          "base.json",
          report({ layers: ["sha256:other"], results: [osResult()] }),
        ),
      ARGS,
      /is not the base of the image/,
    ],
    [
      "no lockfile",
      () => rmSync(join(dir, "package-lock.json")),
      ARGS,
      /package-lock.json is missing/,
    ],
    [
      "a broken lockfile",
      () => write("package-lock.json", "{"),
      ARGS,
      /package-lock.json is not valid JSON/,
    ],
    [
      "a broken acceptance file",
      () => {
        mkdirSync(join(dir, ".github"));
        write(ACCEPTANCES, "{");
      },
      ARGS,
      /accepted-advisories.json is not valid JSON/,
    ],
  ])("stops with exit code 2 on %s", (_, prepare, argv, message) => {
    prepare();
    expect(run(undefined, argv)).toBe(2);
    expect(out[0]).toMatch(message);
    expect(out[1]).toMatch(/^Usage: node scripts\/check-image-scan.mjs/);
  });

  it("lets an unexpected error through", () => {
    expect(() => run(undefined, null)).toThrow(TypeError);
  });
});
