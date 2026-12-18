import { createHmac } from "node:crypto";

/**
 * The current 6-digit code for a TOTP secret, the way an authenticator app
 * computes it (RFC 6238: HMAC-SHA1, 30-second steps). Written out here rather
 * than taken from Better Auth, so the sign-in checks the app against the
 * standard and not against itself. Better Auth uses the secret's UTF-8 bytes
 * as the key (the QR code carries them in Base32).
 */
export function totp(secret: string, now = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const hmac = createHmac("sha1", Buffer.from(secret, "utf8"))
    .update(counter)
    .digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}
