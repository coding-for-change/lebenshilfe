import "server-only";

import { logger } from "./logger";
import { deleteObjects } from "./storage";

/**
 * Runs `write`, which stores a row signed with the image `signatureKey` that
 * was uploaded just before. If the write fails (refused because the same
 * form was sent twice at once, say), no row points at the image, so it is
 * deleted: a signature is personal data, and none is kept that signs
 * nothing. Best effort: a failed deletion is logged without the key, and the
 * write's own error is passed on either way.
 */
export async function writeSignedOrDeleteSignature<T>(
  signatureKey: string,
  userId: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const { failed, firstError } = await deleteObjects([signatureKey]);
    if (failed.length > 0) {
      logger.error(
        { err: firstError, userId },
        "could not delete the signature image of a write that failed",
      );
    }
    throw error;
  }
}
