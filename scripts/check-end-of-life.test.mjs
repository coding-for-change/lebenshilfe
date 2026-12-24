import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  API,
  argumentsOf,
  CheckError,
  fetchRelease,
  judgeRelease,
  main,
  releasesOf,
  summaryOf,
  WARN_DAYS,
} from "./check-end-of-life.mjs";

// Made-up releases and dates, in the shape of endoflife.date's answers.
const NODE = {
  what: "Node.js",
  product: "nodejs",
  release: "98",
  version: "v98.1.2",
};
const day = (text) => new Date(`${text}T00:00:00Z`);

/** A fetch that answers each URL from `answers` (a status and a body). */
function fakeFetch(answers) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const answer = answers[url];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) return { status: 404, ok: false };
    return {
      status: answer.status ?? 200,
      ok: (answer.status ?? 200) < 300,
      json: async () => {
        if (answer.body === "broken") throw new SyntaxError("Unexpected token");
        return answer.body;
      },
    };
  };
  return { fetch, calls };
}

describe("releasesOf", () => {
  it("names Node.js by its major and the database by its release series", () => {
    expect(releasesOf({ node: "v98.1.2", database: "9.7.3-6" })).toEqual([
      NODE,
      {
        what: "MySQL release series (Percona Server too)",
        product: "mysql",
        release: "9.7",
        version: "9.7.3-6",
      },
    ]);
    expect(releasesOf({ node: "98.1.2", database: "9.7.3" })[0].release).toBe(
      "98",
    );
    expect(
      releasesOf({ node: "v98.1.2", database: "99.4.2-MariaDB-ubu2404" })[1],
    ).toEqual({
      what: "MariaDB",
      product: "mariadb",
      release: "99.4",
      version: "99.4.2-MariaDB-ubu2404",
    });
  });

  it.each([
    [{ database: "9.7.3" }, /--node must be a Node.js version .* got ""/],
    [{ node: "26", database: "9.7.3" }, /--node must be/],
    [{ node: "v98.1.2" }, /--database must be a version .* got ""/],
    [{ node: "v98.1.2", database: "Percona 9.7" }, /--database must be/],
  ])("refuses %j", (versions, message) => {
    expect(() => releasesOf(versions)).toThrow(CheckError);
    expect(() => releasesOf(versions)).toThrow(message);
  });
});

describe("judgeRelease", () => {
  const today = day("2099-01-01");

  it("fails a release past its end of life", () => {
    expect(judgeRelease(NODE, { eolFrom: "2098-12-31" }, today)).toEqual({
      verdict: "fail",
      state:
        "Node.js 98 is past its end of life since 2098-12-31 and gets no more security fixes: move to a supported release.",
    });
  });

  it(`warns from ${WARN_DAYS} days before the end of life, through its last day`, () => {
    expect(WARN_DAYS).toBe(180);
    expect(judgeRelease(NODE, { eolFrom: "2099-01-01" }, today)).toMatchObject({
      verdict: "warn",
      state: expect.stringMatching(/on 2099-01-01 \(in 0 days\)/),
    });
    expect(judgeRelease(NODE, { eolFrom: "2099-01-02" }, today).state).toMatch(
      /\(in 1 day\)/,
    );
    expect(judgeRelease(NODE, { eolFrom: "2099-06-30" }, today)).toMatchObject({
      verdict: "warn",
      state: expect.stringMatching(/in 180 days/),
    });
    expect(judgeRelease(NODE, { eolFrom: "2099-07-01" }, today)).toEqual({
      verdict: "pass",
      state: "Node.js 98 is supported until 2099-07-01 (in 181 days).",
    });
  });

  it("passes a release without an end-of-life date, unless it is marked as ended", () => {
    expect(judgeRelease(NODE, { eolFrom: null, isEol: false }, today)).toEqual({
      verdict: "pass",
      state: "Node.js 98 has no end-of-life date yet.",
    });
    expect(
      judgeRelease(NODE, { eolFrom: null, isEol: true }, today).verdict,
    ).toBe("fail");
    expect(judgeRelease(NODE, null, today).verdict).toBe("pass");
  });
});

describe("fetchRelease", () => {
  const url = `${API}/nodejs/releases/98`;

  it("returns the result of the release endpoint", async () => {
    const { fetch, calls } = fakeFetch({
      [url]: { body: { result: { eolFrom: "2099-04-30" } } },
    });
    expect(await fetchRelease(NODE, { fetch })).toEqual({
      eolFrom: "2099-04-30",
    });
    expect(calls).toEqual([
      "https://endoflife.date/api/v1/products/nodejs/releases/98",
    ]);
  });

  it.each([
    [
      "a network error",
      new TypeError("fetch failed"),
      /could not be reached for Node.js 98 \(fetch failed\)/,
    ],
    ["an unknown release", undefined, /knows no release 98 of nodejs/],
    ["a server error", { status: 503 }, /answered 503/],
    ["an answer that is no JSON", { body: "broken" }, /is not JSON/],
    [
      "an answer without a result",
      { body: { result: null } },
      /has no "result"/,
    ],
  ])("stops on %s", async (_, answer, message) => {
    const { fetch } = fakeFetch({ [url]: answer });
    await expect(fetchRelease(NODE, { fetch })).rejects.toThrow(CheckError);
    await expect(fetchRelease(NODE, { fetch })).rejects.toThrow(message);
  });
});

describe("summaryOf", () => {
  it("lists each release with its version and verdict", () => {
    const text = summaryOf([{ item: NODE, verdict: "warn", state: "soon." }]);
    expect(text).toBe(
      [
        "## End of life",
        "",
        "Dates from endoflife.date. Warns 180 days ahead, fails after the end of life.",
        "",
        "| What | Version | Verdict |",
        "| --- | --- | --- |",
        "| Node.js 98 | v98.1.2 | ⚠️ warns: soon. |",
        "",
        "",
      ].join("\n"),
    );
  });
});

describe("argumentsOf", () => {
  it("reads both versions, also written with =", () => {
    expect(argumentsOf(["--node", "v98.1.2", "--database=9.7.3"])).toEqual({
      node: "v98.1.2",
      database: "9.7.3",
    });
  });

  it("refuses an unknown argument", () => {
    expect(() => argumentsOf(["--mysql", "9.7.3"])).toThrow(
      /Unknown argument: --mysql/,
    );
  });
});

describe("main", () => {
  const ARGS = ["--node", "v98.1.2", "--database", "9.7.3-6"];
  const answers = (nodeEol, mysqlEol) => ({
    [`${API}/nodejs/releases/98`]: { body: { result: { eolFrom: nodeEol } } },
    [`${API}/mysql/releases/9.7`]: { body: { result: { eolFrom: mysqlEol } } },
  });
  const run = async (fetchAnswers, { argv = ARGS, env = {} } = {}) => {
    const out = [];
    const code = await main({
      now: new Date("2099-01-01T09:00:00Z"),
      log: (line) => out.push(line),
      error: (line) => out.push(line),
      argv,
      env,
      fetch: fakeFetch(fetchAnswers).fetch,
    });
    return { code, out };
  };

  it("passes and warns, and writes the summary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "end-of-life-"));
    try {
      const summary = join(dir, "summary.md");
      const { code, out } = await run(answers("2099-03-01", "2105-04-30"), {
        env: { GITHUB_STEP_SUMMARY: summary },
      });
      expect(code).toBe(0);
      expect(out).toEqual([
        "::warning title=End of life::Node.js 98 reaches its end of life on 2099-03-01 (in 59 days): plan the move to a supported release.",
        expect.stringMatching(
          /^End of life: MySQL release series \(Percona Server too\) 9.7 is supported until 2105-04-30/,
        ),
      ]);
      expect(readFileSync(summary, "utf8")).toContain(
        "| MySQL release series (Percona Server too) 9.7 | 9.7.3-6 | ✅ passes:",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when a release is past its end of life", async () => {
    const { code, out } = await run(answers("2099-06-01", "2098-04-30"));
    expect(code).toBe(1);
    expect(out).toContainEqual(
      expect.stringMatching(
        /^::error title=End of life::MySQL release series .* past its end of life since 2098-04-30/,
      ),
    );
  });

  it("stops with exit code 2 when it cannot check", async () => {
    const unreachable = await run({});
    expect(unreachable.code).toBe(2);
    expect(unreachable.out).toEqual([
      expect.stringMatching(
        /^End of life: endoflife.date knows no release 98 of nodejs/,
      ),
      expect.stringMatching(/^Usage: node scripts\/check-end-of-life.mjs/),
    ]);
    const badArgs = await run({}, { argv: ["--node"] });
    expect(badArgs.code).toBe(2);
    expect(badArgs.out[0]).toMatch(/--node must be/);
  });

  it("lets an unexpected error through", async () => {
    await expect(run({}, { argv: null })).rejects.toThrow(TypeError);
  });
});
