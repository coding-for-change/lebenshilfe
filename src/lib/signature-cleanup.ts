import "server-only";

import { UserError } from "./action-result";
import { errorFields, logger } from "./logger";
import { deleteObjects } from "./storage";

/** The kind of row a signature image signs, for the server log. */
export type SignedObjectType =
  | "Event"
  | "MonthlyReport"
  | "PendingVertretungRequest";

/**
 * Runs `write`, which stores a row signed with the image `signatureKey` that
 * was uploaded just before, in one transaction. If we refused the write (a
 * UserError: the same form sent twice at once, say), nothing was saved and no
 * row points at the image, so it is deleted: a signature is personal data,
 * and none is kept that signs nothing. Best effort: a failed deletion is
 * logged without the key, and the write's own error is passed on either way.
 *
 * Any other error keeps the image: the row may have been saved after all (a
 * transaction that timed out, P2028, while its COMMIT was already on the way;
 * a connection lost during the COMMIT), and then the image is its proof for
 * billing. It is logged with the kind of row and the error's name and code,
 * never the key or the person. `scripts/list-unused-signatures.ts` lists the
 * images that no row uses.
 *
 * Call it around the transaction, so the commit's own error reaches it and no
 * storage call holds the transaction's locks. Every image needs a key of its
 * own: deleting it must never take another row's image.
 */
export async function writeSignedOrDeleteSignature<T>(
  signatureKey: string,
  objectType: SignedObjectType,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof UserError)) {
      logger.error(
        { objectType, ...errorFields(error) },
        "[signature] a signed write failed; its image is kept, since the row may have been saved",
      );
      throw error;
    }
    const { failed, firstError } = await deleteObjects([signatureKey]);
    if (failed.length > 0) {
      logger.error(
        { objectType, ...errorFields(firstError) },
        "could not delete the signature image of a write that failed",
      );
    }
    throw error;
  }
}
