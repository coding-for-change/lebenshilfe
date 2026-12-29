// A stand-in for the settings source, for local development only.
//
// The settings poller (src/lib/settings-source.ts) fetches an instance's
// settings from an external source. This stub answers the same way, from the
// files in scripts/settings-source-stub/:
//   - keys.json: { "<instanceId>": "<key>" }
//   - instances/<instanceId>.json: the settings, sent as they are
// Both are read again on every request, so a change takes effect at once. The
// instance file is not parsed, so broken JSON can be tested too.
//
//   GET /instances/{instanceId}/settings, header Authorization: Bearer <key>
//   200 application/json  the instance file
//   401 (no body)         key missing or wrong, key of another instance, or
//                         instance unknown; the reason goes to this log only
//   404 (no body)         any other method or path
//   500 (no body)         an error in the stub itself
//
// Start: node scripts/settings-source-stub.mjs (port SETTINGS_SOURCE_STUB_PORT,
// default 8787, on 127.0.0.1 only). Then point the app at it, e.g.
// SETTINGS_SOURCE_URL=http://127.0.0.1:8787, INSTANCE_ID=example and
// SETTINGS_SOURCE_KEY=<the key in keys.json>.
//
// Development only: the app never imports it, and it must not run anywhere
// else. The key in keys.json is made up and protects nothing.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "settings-source-stub",
);
const PORT = Number(process.env.SETTINGS_SOURCE_STUB_PORT || 8787);
const HOST = "127.0.0.1";

// The instance id becomes part of a file path, so it is limited to the form of
// INSTANCE_ID (src/lib/settings-source.ts): no dots, no slashes.
const ROUTE = /^\/instances\/([a-z0-9-]+)\/settings$/;

/** True when both keys are equal, in time that does not depend on where they differ. */
function sameKey(given, expected) {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  // timingSafeEqual needs equal lengths; comparing b with itself keeps the
  // time the same when they differ.
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

/** The bearer key from the Authorization header, or null. */
function bearerKey(header) {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  return match ? match[1] : null;
}

function reply(res, status, body) {
  if (body === undefined) {
    res.writeHead(status, { "Content-Length": 0 });
    res.end();
  } else {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": body.length,
    });
    res.end(body);
  }
}

async function handle(req, res) {
  const { pathname } = new URL(req.url ?? "/", "http://stub");
  const route = ROUTE.exec(pathname);
  if (req.method !== "GET" || !route) {
    console.log(`404 ${req.method} ${pathname}`);
    return reply(res, 404);
  }
  const instanceId = route[1];

  const keys = JSON.parse(
    await readFile(path.join(DATA_DIR, "keys.json"), "utf8"),
  );
  const given = bearerKey(req.headers.authorization);
  const expected = Object.hasOwn(keys, instanceId) ? keys[instanceId] : null;

  let refused = null;
  if (given === null) {
    refused = "no key";
  } else if (expected === null) {
    refused = "unknown instance";
  } else if (!sameKey(given, expected)) {
    const ofOther = Object.entries(keys).some(
      ([id, key]) => id !== instanceId && sameKey(given, key),
    );
    refused = ofOther ? "key of another instance" : "wrong key";
  }
  if (refused) {
    console.log(`401 ${instanceId}: ${refused}`);
    return reply(res, 401);
  }

  // A known instance without a settings file is an error of the stub's data.
  const body = await readFile(
    path.join(DATA_DIR, "instances", `${instanceId}.json`),
  );
  console.log(`200 ${instanceId}: ${body.length} bytes`);
  return reply(res, 200, body);
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.log(`500 ${req.method} ${req.url}: ${error.message}`);
    if (!res.headersSent) reply(res, 500);
    else res.destroy();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Settings source stub on http://${HOST}:${PORT}`);
});
