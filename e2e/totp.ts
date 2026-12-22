import { createHmac } from "node:crypto";

/** How long one TOTP code is valid: RFC 6238's 30-second steps. */
const STEP_MS = 30_000;

/**
 * The current 6-digit code for a TOTP secret, the way an authenticator app
 * computes it (RFC 6238: HMAC-SHA1, 30-second steps). Written out here rather
 * than taken from Better Auth, so the sign-in checks the app against the
 * standard and not against itself. Better Auth uses the secret's UTF-8 bytes
 * as the key (the QR code carries them in Base32): pass the secret as text,
 * or the key's bytes as a Buffer (fromBase32).
 */
export function totp(secret: string | Buffer, now = Date.now()): string {
  const key = typeof secret === "string" ? Buffer.from(secret, "utf8") : secret;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / STEP_MS)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * The key bytes of a secret as an authenticator app gets it to type in by
 * hand: Base32 (RFC 4648), as the 2FA setup page shows it ("Oder Schlüssel
 * manuell eingeben"). Padding and spaces are ignored.
 */
export function fromBase32(text: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text.toUpperCase().replace(/[=\s]/g, "")) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error(`Not Base32: "${char}" in ${text}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/**
 * A 6-digit code that is wrong for the secret now: none of the codes of the
 * current step and the steps next to it, which a server may still accept for
 * a clock that is a little off.
 */
export function wrongTotp(secret: string | Buffer, now = Date.now()): string {
  const valid = new Set(
    [-1, 0, 1].map((step) => totp(secret, now + step * STEP_MS)),
  );
  for (let digit = 0; digit <= 9; digit += 1) {
    const candidate = String(digit).repeat(6);
    if (!valid.has(candidate)) return candidate;
  }
  throw new Error("No wrong code found.");
}
