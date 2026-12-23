import { Console } from "node:console";
import { Writable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureServerLog } from "../../tests/server-log";
import { guardConsole } from "@/lib/console-guard";
import { REDACT_PATHS, logger } from "@/lib/logger";

// Generated values, built from a fixed seed, through the server logger and
// the guarded console:
// - with errors in them (whose message and fields name a person), no line
//   names the person;
// - without errors, the line is exactly what pino, or the console, writes
//   without the walk.
// The values mix what the walk has to read the way JSON.stringify or
// util.inspect does: plain objects and arrays, Maps and Sets (also with
// fields set on them), class instances, objects with a toJSON that returns
// the object itself, a new object (one that leaves the fields out too),
// another object with a toJSON, or an error, errors of every shape, cycles,
// dates and symbol keys.
//
// A failure names the seed of its case: set SEED to it and CASES to 1 to run
// that case alone.

const ADDRESS = "testperson@example.org";
const SEED = 20_261_223;
const CASES = 5_000;
const MAX_DEPTH = 4;

// A small seeded generator (mulberry32): the same seed, the same values.
function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Generator = {
  random: () => number;
  withErrors: boolean;
  // The objects the value being built is inside: a field can point back to
  // one of them.
  ancestors: object[];
};

const below = (g: Generator, count: number) => Math.floor(g.random() * count);

// Field names; "__proto__" is set as a field, as JSON.parse does, and a
// "toJSON" field holds data, not a function.
const KEYS = ["id", "count", "items", "inner", "detail", "__proto__", "toJSON"];

function setField(target: object, key: PropertyKey, value: unknown) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

class Box {}

class SelfJson {
  toJSON() {
    return this;
  }
}

// toJSON returns a new object on each call, with the same content.
class FreshJson {
  content: unknown;
  toJSON() {
    return { kind: "fresh", content: this.content };
  }
}

// toJSON returns a new object that leaves its fields out.
class HideJson {
  toJSON() {
    return { kind: "hidden" };
  }
}

// toJSON returns what it wraps: another object with a toJSON, an error, a
// Map or anything else.
class WrapJson {
  inner: unknown;
  toJSON() {
    return this.inner;
  }
}

class MailError extends Error {
  readonly meta = { to: [ADDRESS] };
  constructor() {
    super(`Recipient <${ADDRESS}> rejected`);
  }
}

// An error whose message, fields, cause, name, code or stack name the
// person.
function personalError(g: Generator): unknown {
  switch (below(g, 9)) {
    case 0:
      return Object.assign(new Error(`rejected: <${ADDRESS}>`), {
        code: "EENVELOPE",
        response: `550 5.1.1 <${ADDRESS}>`,
        responseCode: 550,
        rejected: [ADDRESS],
      });
    case 1:
      return new TypeError(`bad recipient ${ADDRESS}`, {
        cause: Object.assign(new Error(ADDRESS), { to: ADDRESS }),
      });
    case 2:
      return new MailError();
    case 3:
      // Error-like: not an Error, but with a stack.
      return {
        name: "Error",
        message: ADDRESS,
        stack: `Error: ${ADDRESS}\n    at send (mail.js:1:1)`,
        to: ADDRESS,
      };
    case 4:
      return new AggregateError([new Error(ADDRESS)], ADDRESS);
    case 5:
      return Object.assign(new Error(ADDRESS), {
        toJSON: () => ({ to: ADDRESS }),
      });
    case 6:
      return Object.assign(new RangeError(ADDRESS), {
        [Symbol("to")]: ADDRESS,
        meta: new Map([[ADDRESS, new Set([ADDRESS])]]),
      });
    case 7:
      return Object.assign(new Error("failed"), {
        name: ADDRESS,
        code: ADDRESS,
        digest: ADDRESS,
      });
    default: {
      const error = new Error("failed");
      error.stack = `Error: failed\n    at send (/srv/${ADDRESS}/mail.js:1:1)`;
      return error;
    }
  }
}

function leaf(g: Generator): unknown {
  if (g.withErrors && g.random() < 0.35) return personalError(g);
  const n = below(g, 1000);
  switch (below(g, 6)) {
    case 0:
      return n;
    case 1:
      return `text ${n}`;
    case 2:
      return n % 2 === 0;
    case 3:
      return null;
    case 4:
      return undefined;
    default:
      return new Date(Date.UTC(2026, n % 12, (n % 28) + 1));
  }
}

// A container, with its children built while it is an ancestor.
function filled<T extends object>(
  g: Generator,
  container: T,
  fill: (container: T) => void,
): T {
  g.ancestors.push(container);
  fill(container);
  g.ancestors.pop();
  return container;
}

// Fields on an object, sometimes one under a symbol key.
function addFields(g: Generator, target: object, depth: number, count: number) {
  for (let index = 0; index < count; index++) {
    setField(target, KEYS[below(g, KEYS.length)], build(g, depth + 1));
  }
  if (g.random() < 0.3) setField(target, Symbol("note"), build(g, depth + 1));
}

function build(g: Generator, depth: number): unknown {
  if (depth >= MAX_DEPTH || (depth > 0 && g.random() < 0.2)) return leaf(g);
  const size = () => below(g, 4);
  switch (below(g, 13)) {
    case 0:
      return filled(g, {}, (object) => addFields(g, object, depth, size()));
    case 1:
      return filled(g, [] as unknown[], (array) => {
        for (let index = size(); index > 0; index--) {
          array.push(build(g, depth + 1));
        }
        if (g.random() < 0.2) addFields(g, array, depth, 1);
      });
    case 2:
      return filled(g, new Map<unknown, unknown>(), (map) => {
        for (let index = size(); index > 0; index--) {
          const key = g.random() < 0.3 ? build(g, depth + 1) : `k${index}`;
          map.set(key, build(g, depth + 1));
        }
        if (g.random() < 0.4) addFields(g, map, depth, 1);
      });
    case 3:
      return filled(g, new Set<unknown>(), (set) => {
        for (let index = size(); index > 0; index--) {
          set.add(build(g, depth + 1));
        }
        if (g.random() < 0.4) addFields(g, set, depth, 1);
      });
    case 4:
      return filled(g, new Box(), (box) => addFields(g, box, depth, size()));
    case 5:
      return filled(g, new SelfJson(), (self) =>
        addFields(g, self, depth, size()),
      );
    case 6:
      return fresh(g, depth);
    case 7:
      // toJSON returns another object with a toJSON (or, sometimes, an
      // error, when the value may hold errors).
      return filled(g, new WrapJson(), (wrap) => {
        wrap.inner =
          g.withErrors && g.random() < 0.3
            ? personalError(g)
            : withToJson(g, depth + 1);
      });
    case 8:
      return filled(g, new WrapJson(), (wrap) => {
        wrap.inner = build(g, depth + 1);
      });
    case 9: {
      // An object literal whose own toJSON field returns what it holds.
      const inner = build(g, depth + 1);
      return filled(g, { toJSON: () => inner }, (object) =>
        addFields(g, object, depth, below(g, 2)),
      );
    }
    case 10:
      return filled(g, new HideJson(), (hidden) =>
        addFields(g, hidden, depth, 1 + below(g, 2)),
      );
    case 11:
      return g.ancestors.length > 0
        ? g.ancestors[below(g, g.ancestors.length)]
        : leaf(g);
    default:
      return leaf(g);
  }
}

// Not an ancestor of its content: a field pointing back to it would make the
// JSON endless, a new object on each call, which JSON.stringify cannot
// write (pino then writes 5 levels, the walk 12).
function fresh(g: Generator, depth: number): FreshJson {
  const object = new FreshJson();
  object.content = build(g, depth + 1);
  return object;
}

function withToJson(g: Generator, depth: number): unknown {
  switch (below(g, 4)) {
    case 0:
      return filled(g, new SelfJson(), (self) =>
        addFields(g, self, depth, 1 + below(g, 2)),
      );
    case 1:
      return filled(g, new HideJson(), (hidden) =>
        addFields(g, hidden, depth, 1 + below(g, 2)),
      );
    case 2:
      return fresh(g, depth);
    default:
      return filled(g, new WrapJson(), (wrap) => {
        wrap.inner = build(g, depth + 1);
      });
  }
}

function generate(seed: number, withErrors: boolean): unknown {
  const g: Generator = { random: randomFrom(seed), withErrors, ancestors: [] };
  return build(g, 0);
}

// Every case's seed, and whether its value may hold errors: every odd seed.
const cases = Array.from({ length: CASES }, (_, index) => ({
  seed: SEED + index,
  withErrors: (SEED + index) % 2 === 1,
}));

describe("generated values in the server log", () => {
  let log: ReturnType<typeof captureServerLog>;
  beforeEach(() => {
    log = captureServerLog(logger);
  });
  afterEach(() => {
    log.stop();
  });

  // Pino as the server logger is set up, without the walk: with its
  // redaction, which drops a field named __proto__ one level down.
  function plainLine(value: unknown): string {
    let line = "";
    const plain = pino(
      {
        level: "info",
        base: undefined,
        timestamp: false,
        formatters: { level: (label) => ({ level: label }) },
        redact: { paths: REDACT_PATHS, remove: true },
      },
      { write: (chunk: string) => (line = chunk) },
    );
    plain.info({ data: value }, "generated");
    return line;
  }

  it(`never writes the address, and writes a value without errors as pino does (${CASES} cases)`, () => {
    for (const { seed, withErrors } of cases) {
      const value = generate(seed, withErrors);
      log.lines.length = 0;
      logger.info({ data: value }, "generated");

      expect(log.lines, `seed ${seed}`).toHaveLength(1);
      const line = log.lines[0];
      expect(line, `seed ${seed}`).not.toContain("testperson");
      expect(line, `seed ${seed}`).not.toContain("example.org");
      // A toJSON that throws: pino writes the whole field as its own
      // "[unable to serialize, …]", the walk only the object as
      // "[unreadable]". Here a field named "__proto__" holding a Date, which
      // pino's redaction makes the prototype of a copy, whose inherited
      // toJSON then throws.
      const plain = plainLine(value);
      if (!withErrors && !plain.includes('"[unable to serialize')) {
        const withoutWalk = line.replace(
          /,"time":\d+,"pid":\d+,"hostname":"(?:[^"\\]|\\.)*"/,
          "",
        );
        expect(withoutWalk, `seed ${seed}`).toBe(plain);
      }
    }
  });
});

describe("generated values on the guarded console", () => {
  function nodeConsole(guarded: boolean) {
    let output = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk);
        done();
      },
    });
    const node = new Console({ stdout: sink, stderr: sink });
    if (guarded) guardConsole(node);
    return {
      node,
      take: () => {
        const taken = output;
        output = "";
        return taken;
      },
    };
  }

  // The ways a server prints a value: as it is, after text, with the format
  // string's %o (util.inspect with hidden fields), %j (JSON.stringify) or
  // %s, and console.dir.
  const PRINTS: ((node: Console, value: unknown) => void)[] = [
    (node, value) => node.log(value),
    (node, value) => node.error("failed", value),
    (node, value) => node.warn("value: %o", value),
    (node, value) => node.info("value: %j", value),
    (node, value) => node.log("%s and %j", value, value),
    (node, value) => node.dir(value, { depth: 4 }),
  ];

  it(`never prints the address, and prints a value without errors as the console does (${CASES} cases)`, () => {
    const guarded = nodeConsole(true);
    const plain = nodeConsole(false);
    for (const { seed, withErrors } of cases) {
      const print = PRINTS[seed % PRINTS.length];
      const value = generate(seed, withErrors);
      print(guarded.node, value);
      const output = guarded.take();

      expect(output, `seed ${seed}`).not.toContain("testperson");
      expect(output, `seed ${seed}`).not.toContain("example.org");
      if (!withErrors) {
        print(plain.node, value);
        expect(output, `seed ${seed}`).toBe(plain.take());
      }
    }
  });
});
