import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import path from "node:path";
import { mailDir, smtpPort } from "./env";

// The mail catcher of the end-to-end run: a minimal SMTP server on this
// machine, so a test can open what the app sends, such as the link of a
// password reset. It needs no service in CI and no container: global setup
// starts it in the Playwright runner (startMailCatcher), the app sends to it
// with its own transport (src/lib/mail.ts, nodemailer: SMTP_HOST and
// SMTP_PORT from e2e/env.ts), and it keeps each mail as a file in mailDir.
// The tests read them there (receivedMails); the seed empties it with the
// database (clearMails).
//
// It speaks just enough SMTP for nodemailer without TLS (RFC 5321: EHLO,
// MAIL, RCPT, DATA, RSET, NOOP, QUIT), and reads just enough MIME for the
// app's mails: the subject and the plain-text part. It is not a general mail
// server or parser.
//
// It accepts every recipient, except the first mail of a test to an address
// that starts with REFUSE_FIRST_MAIL_PREFIX (below): as when a mail server
// is down for a moment.

/** A mail as the app sent it. */
export type Mail = {
  /** The recipients (RCPT TO). */
  to: string[];
  subject: string;
  /** The plain-text part. */
  text: string;
};

/**
 * The catcher refuses the first mail of a test to an address that starts
 * with this (550, as a server refusing the recipient), and accepts the next
 * one: for a test of what the app does when a mail can't be sent. No other
 * address is ever refused. A test uses it in a made-up address of its own,
 * such as `${REFUSE_FIRST_MAIL_PREFIX}erika@example.test`.
 */
export const REFUSE_FIRST_MAIL_PREFIX = "refuse-first-mail-";

// ---- The server (global setup) ----

let saved = 0;

/** Stores a mail. Written under another name first, so no reader sees half. */
async function store(to: string[], raw: string) {
  saved += 1;
  const name = `${Date.now()}-${String(saved).padStart(6, "0")}`;
  const file = path.join(mailDir, `${name}.json`);
  await writeFile(`${file}.part`, JSON.stringify({ to, raw }));
  await rename(`${file}.part`, file);
}

/**
 * Whether this is the first mail of the test to `address`. Each answer is a
 * file in mailDir, so clearMails (with the seed, before every test) starts
 * the count again. Created exclusively: of two at once, only one is first.
 */
async function firstMailTo(address: string): Promise<boolean> {
  const marker = path.join(mailDir, `${encodeURIComponent(address)}.refused`);
  try {
    await writeFile(marker, "", { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** One SMTP conversation with a client (the app). */
function converse(socket: Socket) {
  // Each character one byte: what the app sends is 7-bit MIME, and the bytes
  // come back as they were (Buffer.from(raw, "latin1")).
  socket.setEncoding("latin1");
  socket.on("error", () => socket.destroy());
  const reply = (line: string) => socket.write(`${line}\r\n`);

  let pending = "";
  let recipients: string[] = [];
  let data: string[] | null = null;

  const onLine = (line: string) => {
    if (data) {
      if (line === ".") {
        const raw = data.join("\r\n");
        const to = recipients;
        data = null;
        recipients = [];
        store(to, raw).then(
          () => reply("250 OK"),
          () => reply("451 The mail could not be stored"),
        );
        return;
      }
      // Dot-stuffing: the client doubles a leading dot.
      data.push(line.startsWith(".") ? line.slice(1) : line);
      return;
    }
    const verb = line.slice(0, 4).toUpperCase();
    if (verb === "EHLO") return reply("250 localhost");
    if (verb === "HELO") return reply("250 localhost");
    if (verb === "MAIL" || verb === "RSET") {
      recipients = [];
      return reply("250 OK");
    }
    if (verb === "RCPT") {
      const address = /<([^>]*)>/.exec(line)?.[1]?.toLowerCase();
      if (!address) return reply("501 No recipient");
      if (!address.startsWith(REFUSE_FIRST_MAIL_PREFIX)) {
        recipients.push(address);
        return reply("250 OK");
      }
      firstMailTo(address).then(
        (first) => {
          if (first) {
            reply(`550 5.1.1 <${address}>: Recipient address rejected`);
            return;
          }
          recipients.push(address);
          reply("250 OK");
        },
        () => reply("451 The recipient could not be checked"),
      );
      return;
    }
    if (verb === "DATA") {
      data = [];
      return reply("354 End data with <CR><LF>.<CR><LF>");
    }
    if (verb === "NOOP") return reply("250 OK");
    if (verb === "QUIT") {
      reply("221 Bye");
      socket.end();
      return;
    }
    reply("502 Command not implemented");
  };

  socket.on("data", (chunk: string) => {
    pending += chunk;
    for (let end = pending.indexOf("\r\n"); end !== -1; ) {
      onLine(pending.slice(0, end));
      pending = pending.slice(end + 2);
      end = pending.indexOf("\r\n");
    }
  });
  reply("220 localhost E2E mail catcher");
}

/**
 * Starts the mail catcher on smtpPort (this machine only) with an empty
 * mailDir. Resolves to the function that stops it and deletes the mails.
 */
export async function startMailCatcher(): Promise<() => Promise<void>> {
  await rm(mailDir, { recursive: true, force: true });
  await mkdir(mailDir, { recursive: true });
  const server = createServer(converse);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(smtpPort, "127.0.0.1", () => resolve());
  });
  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(mailDir, { recursive: true, force: true });
  };
}

// ---- Reading (the tests) ----

type Part = { headers: Map<string, string>; body: string };

/** A message or a MIME part: its headers (unfolded, by lower-case name) and body. */
function splitPart(raw: string): Part {
  const end = raw.indexOf("\r\n\r\n");
  const head = end === -1 ? raw : raw.slice(0, end);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers.set(
        line.slice(0, colon).trim().toLowerCase(),
        line.slice(colon + 1).trim(),
      );
    }
  }
  return { headers, body: end === -1 ? "" : raw.slice(end + 4) };
}

/** Quoted-printable (RFC 2045) to the bytes it stands for, as latin1 text. */
function fromQuotedPrintable(text: string): string {
  return text
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
}

const utf8 = (bytes: string) => Buffer.from(bytes, "latin1").toString("utf8");

/** A body in its transfer encoding, as UTF-8 text. */
function decodeBody(body: string, encoding = "7bit"): string {
  switch (encoding.toLowerCase()) {
    case "base64":
      return Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf8");
    case "quoted-printable":
      return utf8(fromQuotedPrintable(body));
    default:
      return utf8(body);
  }
}

/** A header with encoded words (RFC 2047, "=?UTF-8?Q?…?="), as text. */
function decodeHeader(value: string): string {
  return value
    .replace(/(\?=)\s+(?==\?)/g, "$1")
    .replace(
      /=\?[^?]+\?([QqBb])\?([^?]*)\?=/g,
      (_, encoding: string, text: string) =>
        encoding.toUpperCase() === "B"
          ? Buffer.from(text, "base64").toString("utf8")
          : utf8(fromQuotedPrintable(text.replace(/_/g, " "))),
    );
}

/** The first text/plain part of a message or part, decoded; null if none. */
function plainText(part: Part): string | null {
  const type = part.headers.get("content-type") ?? "text/plain";
  if (/^multipart\//i.test(type)) {
    const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
    if (!boundary) return null;
    // The parts between the boundary lines; "--" ends the last.
    for (const piece of part.body.split(`--${boundary}`).slice(1)) {
      if (piece.startsWith("--")) break;
      const text = plainText(splitPart(piece.replace(/^\r\n/, "")));
      if (text !== null) return text;
    }
    return null;
  }
  if (!/^text\/plain/i.test(type)) return null;
  return decodeBody(
    part.body,
    part.headers.get("content-transfer-encoding"),
  ).trim();
}

/** Every mail the catcher has kept, oldest first. */
export async function receivedMails(): Promise<Mail[]> {
  let names: string[];
  try {
    names = await readdir(mailDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const mails: Mail[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    const { to, raw } = JSON.parse(
      await readFile(path.join(mailDir, name), "utf8"),
    ) as { to: string[]; raw: string };
    const message = splitPart(raw);
    mails.push({
      to,
      subject: decodeHeader(message.headers.get("subject") ?? ""),
      text: plainText(message) ?? "",
    });
  }
  return mails;
}

/** Deletes every kept mail: each test starts with an empty mailbox. */
export async function clearMails() {
  let names: string[];
  try {
    names = await readdir(mailDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await Promise.all(
    names.map((name) => rm(path.join(mailDir, name), { force: true })),
  );
}
