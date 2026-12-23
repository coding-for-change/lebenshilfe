// What the server's output may say about an error: its name, code, a few
// numbers and the frames of its stack, never its message or its other fields.
// An error's text can hold personal data: an SMTP refusal names the recipient
// ("550 5.1.1 <name@example.org>", and nodemailer's `rejected` list), a
// PrismaClientValidationError prints the call's arguments, an S3 error the
// object key. Used by the server logger (src/lib/logger.ts) and the console
// guard (src/lib/console-guard.ts). No "server-only": the logger also runs in
// the browser, where none of this is applied.

// A class name or an error code, nothing that could be data.
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * What a log line says about an error: its name and code, e.g.
 * PrismaClientKnownRequestError and P2025, never the error itself. Its message
 * can hold personal data: a PrismaClientValidationError prints the arguments
 * of the call, and other libraries quote the data they failed on. The code is
 * Prisma's `code` (P2…), the `errorCode` of a Prisma initialization error
 * (P1001: database not reachable), a Node code such as ECONNREFUSED, or a mail
 * provider's code (nodemailer's EENVELOPE, Resend's validation_error).
 *
 * A name or code that does not look like an identifier is logged as
 * "unexpected", so no library can put data into these fields. It never
 * throws: it runs in catch blocks whose callers must go on (a sign-in whose
 * record failed), so an error whose fields cannot be read gives "unreadable".
 */
export function errorFields(error: unknown): {
  errorName: string;
  errorCode: string | null;
} {
  if (typeof error !== "object" || error === null) {
    return { errorName: typeof error, errorCode: null };
  }
  try {
    const { name, code, errorCode } = error as Record<string, unknown>;
    const found = [code, errorCode].find(
      (value) => typeof value === "string" || typeof value === "number",
    );
    return {
      errorName: typeof name === "string" ? identifier(name) : "unknown",
      errorCode: found === undefined ? null : identifier(String(found)),
    };
  } catch {
    // A getter or Proxy that throws on read.
    return { errorName: "unreadable", errorCode: null };
  }
}

function identifier(value: string): string {
  return IDENTIFIER.test(value) ? value : "unexpected";
}

/** An error as the server's output writes it. */
export type SafeError = {
  /** The error's name (errorFields). */
  type: string;
  /** Its code (errorFields). */
  code: string | null;
  /** The class it was made with, when that says more than its name. */
  class?: string;
  /** An SMTP reply code (nodemailer): 550 refused, 4xx try again. */
  responseCode?: number;
  /** An HTTP status, as a mail or HTTP library reports it. */
  statusCode?: number;
  /** An AWS SDK error's HTTP status (`$metadata.httpStatusCode`). */
  httpStatusCode?: number;
  /**
   * Next.js's digest of an error: the hash its error page shows the user, so
   * a report can be matched to the log line.
   */
  digest?: string;
  /** The message of a SafeMessageError, a fixed text; never another's. */
  message?: string;
  /** The frames of its stack (stackFrames); never for a cause. */
  stack?: string;
  /** The error it was caused by, the same way, without frames. */
  cause?: SafeError;
};

// Marks a SafeMessageError, also when the class exists twice: Next.js can
// bundle this module into more than one chunk, and `instanceof` would then
// fail.
const SAFE_MESSAGE = Symbol.for("lebenshilfe.safe-message");

// A text the developer wrote out: a string literal type. Never `string`, and
// never a pattern such as `Key ${string}`, the type of a template string
// with a value in it: both can be used as an index signature's key, which a
// literal cannot.
type FixedText<T extends string> =
  Record<never, never> extends Record<T, true> ? never : T;

/**
 * An error whose message the server's output writes, because it is a fixed
 * text written by the developer, with no data in it, such as "S3_BUCKET is
 * not set.". Every other error's message is withheld.
 *
 * Only for fixed texts, such as start-up and configuration errors. Never for a
 * message built from values (a key, an ID, an address, the user's input),
 * however harmless they look. The type refuses a value of type `string`: a
 * variable, a template string or a concatenation with a value in it.
 *
 * What it still accepts, and must not be used for data: a value whose type
 * is a literal or a union of literals (`flag ? "a" : "b"`, an enum value), a
 * cast to a literal type, and an explicit type argument (`<"x">`) with an
 * `any` value. And the message can be changed after the error is made
 * (`error.message = …`, as some code does to add context when it rethrows);
 * the changed text is written too. Don't change it.
 */
export class SafeMessageError<T extends string = string> extends Error {
  constructor(message: FixedText<T>) {
    super(message);
  }
}
Object.defineProperty(SafeMessageError.prototype, SAFE_MESSAGE, {
  value: true,
});

// The longest fixed text that is written; a longer one is withheld too.
const MAX_SAFE_MESSAGE_LENGTH = 300;

/** The message of a SafeMessageError; undefined for every other value. */
export function safeMessageOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    const { message } = error as { message?: unknown };
    return (error as Record<symbol, unknown>)[SAFE_MESSAGE] === true &&
      typeof message === "string" &&
      message.length <= MAX_SAFE_MESSAGE_LENGTH
      ? message
      : undefined;
  } catch {
    return undefined;
  }
}

// Next.js's digest: a number (a hash of the error) or a short identifier
// such as DYNAMIC_SERVER_USAGE. A redirect's digest names its path, which
// does not match.
const DIGEST = /^[A-Za-z0-9_-]{1,40}$/;

// Errors already made safe, so that doing it twice changes nothing: the
// logger's formatter makes them safe first, then its serializers see them.
const SAFE = new WeakSet<object>();
// How many causes deep the chain is followed.
const MAX_CAUSE_DEPTH = 3;

/**
 * An error as the server's output writes it (SafeError): name, code, class,
 * status numbers, Next.js's digest, the frames of its stack and its causes,
 * each the same way. Never its message (unless it is a SafeMessageError) or
 * its other fields. Any value can be passed: a thrown string gives
 * `{ type: "string", code: null }`. Never throws.
 */
export function serializeError(error: unknown): SafeError {
  if (typeof error === "object" && error !== null && SAFE.has(error)) {
    return error as SafeError;
  }
  const safe = safeError(error, 0);
  SAFE.add(safe);
  return safe;
}

function safeError(error: unknown, depth: number): SafeError {
  const { errorName, errorCode } = errorFields(error);
  const safe: SafeError = { type: errorName, code: errorCode };
  if (typeof error !== "object" || error === null) return safe;
  try {
    const fields = error as Record<string, unknown>;
    const className = constructorName(fields);
    if (className !== undefined && className !== errorName) {
      safe.class = className;
    }
    const responseCode = statusNumber(fields.responseCode);
    if (responseCode !== undefined) safe.responseCode = responseCode;
    const statusCode = statusNumber(fields.statusCode);
    if (statusCode !== undefined) safe.statusCode = statusCode;
    const metadata = fields.$metadata;
    if (typeof metadata === "object" && metadata !== null) {
      const httpStatusCode = statusNumber(
        (metadata as Record<string, unknown>).httpStatusCode,
      );
      if (httpStatusCode !== undefined) safe.httpStatusCode = httpStatusCode;
    }
    const { digest } = fields;
    if (typeof digest === "string" && DIGEST.test(digest)) safe.digest = digest;
    const message = safeMessageOf(error);
    if (message !== undefined) safe.message = message;
    if (depth === 0) {
      const stack = stackFrames(error);
      if (stack !== undefined) safe.stack = stack;
    }
    const cause = fields.cause;
    if (depth < MAX_CAUSE_DEPTH && cause !== undefined && cause !== null) {
      safe.cause = safeError(cause, depth + 1);
    }
  } catch {
    // A getter or Proxy that throws on read: keep what was read so far.
  }
  return safe;
}

// The name of the class an error was made with, when it is an identifier and
// says more than a plain object's or a plain Error's.
function constructorName(fields: Record<string, unknown>): string | undefined {
  const made = fields.constructor;
  if (typeof made !== "function") return undefined;
  const { name } = made as { name?: unknown };
  if (typeof name !== "string" || name === "Object" || name === "Error") {
    return undefined;
  }
  return IDENTIFIER.test(name) ? name : undefined;
}

// A whole number of at most three digits, like an SMTP or HTTP status.
function statusNumber(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 999
    ? value
    : undefined;
}

// A stack line that names a place in the code: "at fn (file.js:1:2)",
// "at file.js:1:2", "at new Promise (<anonymous>)", "at async Promise.all
// (index 0)". Anything else, such as a line of a message that spans several
// lines, is not a frame.
const STACK_FRAME =
  /^\s*at \S.*(?::\d+:\d+\)?|\((?:<anonymous>|native|index \d+)\))$/;
// Text that looks like an email address, in a line shaped like a frame. A
// package path such as node_modules/@prisma/client does not match.
const EMAIL_LIKE = /[^\s@/(]+@[^\s@/]+\.[A-Za-z]{2,}/;
const MAX_STACK_FRAMES = 20;
// Longer lines are not frames, and the patterns above need not read them.
const MAX_FRAME_LENGTH = 500;

/**
 * The frames of an error's stack, at most MAX_STACK_FRAMES, one per line.
 * The stack starts with the error's name and message, and a message can span
 * several lines (a PrismaClientValidationError prints the call's arguments):
 * only lines shaped like a frame, without an email address and at most
 * MAX_FRAME_LENGTH long, are kept.
 * Undefined when there is no stack or no frame. Never throws, like
 * errorFields.
 */
function stackFrames(error: object): string | undefined {
  try {
    const { stack } = error as { stack?: unknown };
    if (typeof stack !== "string") return undefined;
    const frames = stack
      .split("\n")
      .filter(
        (line) =>
          line.length <= MAX_FRAME_LENGTH &&
          STACK_FRAME.test(line) &&
          !EMAIL_LIKE.test(line),
      )
      .slice(0, MAX_STACK_FRAMES);
    return frames.length > 0 ? frames.join("\n") : undefined;
  } catch {
    // A getter or Proxy that throws on read.
    return undefined;
  }
}

/**
 * Whether a value is an error: an Error, also one from another realm, or an
 * object with a stack text. A value whose fields cannot be read counts as
 * one, so it is written as "unreadable" and nothing else.
 */
export function isErrorLike(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  try {
    return (
      value instanceof Error ||
      Object.prototype.toString.call(value) === "[object Error]" ||
      typeof (value as { stack?: unknown }).stack === "string"
    );
  } catch {
    return true;
  }
}

// How deep the walk looks for errors. Pino writes a field with
// JSON.stringify, every level of it; only for a value with a cycle does it
// fall back to a writer that stops at 5 levels. Deeper than this, the copy
// says "[Object]", so an error there is not written at all.
const MAX_WALK_DEPTH = 12;
// How many objects one walk looks into. A class instance can hold a large
// graph (a request, a socket); past this many, an object is
// TOO_MANY_OBJECTS.
const MAX_WALK_OBJECTS = 2000;

// What an object past MAX_WALK_OBJECTS is written as. Unlike pino's
// "[Object]" for an object deeper than its depth limit, it says why.
export const TOO_MANY_OBJECTS = "[too many objects]";
const CIRCULAR = "[Circular]";
const UNREADABLE = "[unreadable]";

type WalkState = {
  // The objects the walk is in, as the cycle checks of JSON.stringify and
  // util.inspect see them.
  path: object[];
  objects: number;
  // A reference back to an object on the path: the first pass keeps it and
  // notes it, the second writes it as CIRCULAR (see settle).
  markCycles: boolean;
  sawCycle: boolean;
};

/**
 * Runs a walk over `value`, the whole of it, in up to two passes. The first
 * keeps a reference back to an object on the path as it is. When that
 * changed nothing, `value` is written as it is, and JSON or util.inspect
 * mark its cycles themselves. When it changed something and met such a
 * reference, the copy could lead back to an original that still holds the
 * error, so the second pass writes every such reference as CIRCULAR.
 */
function settle<T>(value: T, walkAll: (state: WalkState) => T): T {
  const first = { path: [], objects: 0, markCycles: false, sawCycle: false };
  const result = walkAll(first);
  if (result === value || !first.sawCycle) return result;
  return walkAll({ path: [], objects: 0, markCycles: true, sawCycle: false });
}

// The checks before the walk goes into an object: a cycle, the depth and
// the count. `inside` returns the object itself when nothing in it changed,
// else a copy.
function enter(
  object: object,
  depth: number,
  state: WalkState,
  inside: () => unknown,
): unknown {
  if (state.path.includes(object)) {
    if (state.markCycles) return CIRCULAR;
    state.sawCycle = true;
    return object;
  }
  if (depth >= MAX_WALK_DEPTH) return "[Object]";
  if (state.objects >= MAX_WALK_OBJECTS) return TOO_MANY_OBJECTS;
  state.objects += 1;
  state.path.push(object);
  try {
    return inside();
  } catch {
    // A getter, toJSON or Proxy that throws.
    return UNREADABLE;
  } finally {
    state.path.pop();
  }
}

// Objects and functions: a function can have fields and a toJSON too.
function isObject(value: unknown): value is object {
  return (
    (typeof value === "object" && value !== null) || typeof value === "function"
  );
}

// defineProperty: a field named "__proto__" stays a field.
function define(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * `value` as the console shows it (util.inspect), with every error in it, up
 * to MAX_WALK_DEPTH deep, replaced by serializeError's safe form. It reads
 * what util.inspect shows: the own enumerable fields of every object, with
 * symbol keys (also those set on an array, a Map, a Set or a function), the
 * items of an array, and the entries of a Map or Set. It ignores toJSON, as
 * util.inspect does. What holds an error is copied: an array, Map or Set as
 * one of its kind, anything else as a plain object of its own fields, which
 * util.inspect shows with the class's name (`Object [Holder] { … }`). What
 * holds none is kept as it is, and so is binary data (a Buffer, a typed
 * array), whose every byte is a field. In a copy, a reference back to an
 * object that contains it becomes "[Circular]"; a field that cannot be read
 * makes its object "[unreadable]"; an object past the first MAX_WALK_OBJECTS
 * becomes TOO_MANY_OBJECTS. Never throws.
 */
export function withSafeErrors(value: unknown): unknown {
  return settle(value, (state) => walkInspect(value, 0, state));
}

/**
 * `value` as JSON.stringify writes it, with every error in it replaced by
 * serializeError's safe form (see walkJson). For a value that the console
 * prints with %j; the log uses safeLogObject. Never throws.
 */
export function withSafeErrorsAsJson(value: unknown): unknown {
  return settle(value, (state) => walkJson(value, "", 0, state));
}

function walkInspect(value: unknown, depth: number, state: WalkState): unknown {
  if (!isObject(value)) return value;
  if (isErrorLike(value)) return serializeError(value);
  return enter(value, depth, state, () =>
    inspectInside(value, depth + 1, state),
  );
}

function inspectInside(
  value: object,
  depth: number,
  state: WalkState,
): unknown {
  // Binary data: every byte is a field ("What is not covered").
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return value;
  let changed = false;
  const safe = (item: unknown) => {
    const safeItem = walkInspect(item, depth, state);
    if (safeItem !== item) changed = true;
    return safeItem;
  };
  const isArray = Array.isArray(value);
  const entries =
    value instanceof Map
      ? [...value].map(([key, item]): [unknown, unknown] => [
          safe(key),
          safe(item),
        ])
      : undefined;
  const items =
    value instanceof Set
      ? [...value].map(safe)
      : isArray
        ? arrayItems(value, safe)
        : undefined;
  const keys = Reflect.ownKeys(value).filter(
    (key) =>
      Object.prototype.propertyIsEnumerable.call(value, key) &&
      !(isArray && isArrayIndex(key)),
  );
  const fields = keys.map((key) =>
    safe((value as Record<PropertyKey, unknown>)[key]),
  );
  if (!changed) return value;
  let copy: object;
  if (entries !== undefined) copy = new Map(entries);
  else if (value instanceof Set) copy = new Set(items);
  else if (items !== undefined) copy = items;
  else {
    copy = {};
    const className = classNameOf(value);
    if (className !== undefined) {
      // util.inspect then shows `Object [Holder] { … }`; JSON leaves it out.
      Object.defineProperty(copy, Symbol.toStringTag, { value: className });
    }
  }
  keys.forEach((key, index) => define(copy, key, fields[index]));
  return copy;
}

// An array's items, with its holes kept as holes.
function arrayItems(
  array: unknown[],
  safe: (item: unknown) => unknown,
): unknown[] {
  const items = new Array<unknown>(array.length);
  for (let index = 0; index < array.length; index++) {
    if (Object.prototype.hasOwnProperty.call(array, index)) {
      items[index] = safe(array[index]);
    }
  }
  return items;
}

function isArrayIndex(key: PropertyKey): boolean {
  return (
    typeof key === "string" &&
    String(Number(key) >>> 0) === key &&
    key !== "4294967295"
  );
}

/**
 * `value`, the field `key` of an object, as JSON.stringify writes it, with
 * every error in it replaced by serializeError's safe form. It follows the
 * spec's SerializeJSONProperty step by step:
 * - an object's toJSON, when it has one, is called once, with the key;
 * - what it returns is written as it is: its own toJSON is not called
 *   again, but that of every value in it is, when JSON reaches it;
 * - an array is written by its items, any other object by its own
 *   enumerable string-keyed fields: a class instance's, and a Map's or Set's
 *   (never their entries).
 * An error is replaced before its toJSON, which can write its message. What
 * holds no error is kept as it is, and JSON calls its toJSON again when it
 * writes it; what holds one becomes a plain copy, without toJSON.
 */
function walkJson(
  value: unknown,
  key: string,
  depth: number,
  state: WalkState,
): unknown {
  if (!isObject(value)) return value;
  if (isErrorLike(value)) return serializeError(value);
  let json: unknown;
  try {
    const { toJSON } = value as { toJSON?: unknown };
    json =
      typeof toJSON === "function"
        ? (toJSON as (key: string) => unknown).call(value, key)
        : value;
  } catch {
    return UNREADABLE;
  }
  // A value written as text or a number, or a function, which JSON leaves
  // out.
  if (typeof json !== "object" || json === null) return value;
  if (json !== value && isErrorLike(json)) return serializeError(json);
  const safe = enter(json, depth, state, () =>
    jsonInside(json, depth + 1, state),
  );
  return safe === json ? value : safe;
}

function jsonInside(json: object, depth: number, state: WalkState): unknown {
  if (Array.isArray(json)) {
    let changed = false;
    const items = Array.from({ length: json.length }, (_, index) => {
      const item: unknown = json[index];
      const safeItem = walkJson(item, String(index), depth, state);
      if (safeItem !== item) changed = true;
      return safeItem;
    });
    return changed ? items : json;
  }
  const keys = Object.keys(json);
  const fields = keys.map((key) => (json as Record<string, unknown>)[key]);
  const safeFields = keys.map((key, index) =>
    walkJson(fields[index], key, depth, state),
  );
  if (safeFields.every((item, index) => item === fields[index])) return json;
  // Without a prototype: pino's redaction copies it field by field (see
  // asRedactionCopy), and a field named "__proto__" stays a field.
  const copy = Object.create(null) as object;
  keys.forEach((key, index) => {
    const item = safeFields[index];
    // JSON leaves these out. A function named toJSON left in the copy would
    // be called on it.
    if (typeof item === "function" || typeof item === "symbol") return;
    if (item !== undefined) define(copy, key, item);
  });
  return copy;
}

// The name of an instance's class, when it is one and an identifier.
function classNameOf(value: object): string | undefined {
  const prototype = Object.getPrototypeOf(value) as {
    constructor?: { name?: unknown };
  } | null;
  if (prototype === null || prototype === Object.prototype) return undefined;
  const name = prototype.constructor?.name;
  return typeof name === "string" && IDENTIFIER.test(name) ? name : undefined;
}

/**
 * A field of a line as the server logger's redaction writes it. With paths
 * like "*.email" (REDACT_PATHS in src/lib/logger.ts), pino writes each field
 * of a line from a shallow copy made by assignment (@pinojs/redact). In that
 * copy, a field named "__proto__" becomes the copy's prototype, so JSON
 * writes the copy without that field, and with the toJSON it inherits from
 * it, if any. Other values are written as they are.
 */
function asRedactionCopy(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value) || value instanceof Date) return value;
  if (!Object.prototype.hasOwnProperty.call(value, "__proto__")) return value;
  const copy = Object.create(
    Object.getPrototypeOf(value) as object | null,
  ) as Record<string, unknown>;
  for (const key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      copy[key] = (value as Record<string, unknown>)[key];
    }
  }
  return copy;
}

/**
 * A log object made safe: every error in it as serializeError writes it,
 * found the way JSON.stringify reads each field (see walkJson), and the
 * values under the keys `err` and `error` as errors, whatever they are (a
 * thrown string too). For pino's `formatters.log`, and a child logger's
 * bindings. The object itself when nothing in it changed.
 */
export function safeLogObject(
  object: Record<string, unknown>,
): Record<string, unknown> {
  return settle(object, (state) => {
    state.path.push(object);
    state.objects = 1;
    let changed = false;
    const safe: Record<string, unknown> = {};
    for (const key of Object.keys(object)) {
      const value = object[key];
      const safeValue =
        (key === "err" || key === "error") && value !== undefined
          ? serializeError(value)
          : walkLogField(value, state);
      if (safeValue !== value) changed = true;
      define(safe, key, safeValue);
    }
    return changed ? safe : object;
  });
}

// A field of a line: read as pino's redaction and JSON write it. The value
// itself when nothing in that changed.
function walkLogField(value: unknown, state: WalkState): unknown {
  let written: unknown;
  try {
    written = asRedactionCopy(value);
  } catch {
    // A getter or Proxy that throws.
    return UNREADABLE;
  }
  // Pino writes each field with JSON.stringify(value), so a toJSON gets ""
  // as its key.
  const safe = walkJson(written, "", 1, state);
  return safe === written ? value : safe;
}

/**
 * An error as one line of text and its frames, for output that is not JSON
 * (the console): "Error [EENVELOPE] SMTP 550", or "Error [P1001] digest
 * 2866506665", then the frames, then "caused by …" for each cause. A
 * SafeMessageError's line ends with its message: "Error (SafeMessageError):
 * S3_BUCKET is not set.".
 */
export function errorText(error: unknown): string {
  const safe = serializeError(error);
  const lines = [headline(safe)];
  if (safe.stack !== undefined) lines.push(safe.stack);
  for (let cause = safe.cause; cause !== undefined; cause = cause.cause) {
    lines.push(`  caused by ${headline(cause)}`);
  }
  return lines.join("\n");
}

function headline(safe: SafeError): string {
  const parts = [safe.type];
  if (safe.class !== undefined) parts.push(`(${safe.class})`);
  if (safe.code !== null) parts.push(`[${safe.code}]`);
  if (safe.responseCode !== undefined) parts.push(`SMTP ${safe.responseCode}`);
  if (safe.statusCode !== undefined) parts.push(`status ${safe.statusCode}`);
  if (safe.httpStatusCode !== undefined) {
    parts.push(`HTTP ${safe.httpStatusCode}`);
  }
  if (safe.digest !== undefined) parts.push(`digest ${safe.digest}`);
  const line = parts.join(" ");
  return safe.message === undefined ? line : `${line}: ${safe.message}`;
}
