-- Links an entry to the Vertretung or indirect-service request it was created
-- from (PendingVertretungRequest.id). Undoing a Vertretung withdraws the
-- entries that carry its request's id. It used to look for the request's
-- signature instead, which an admin's restore removes from an entry.
--
-- No foreign key on purpose: the undo deletes the request, and the withdrawn
-- entries keep its id as history (see the comment in schema.prisma).
ALTER TABLE `event` ADD COLUMN `requestId` VARCHAR(191) NULL;

CREATE INDEX `event_requestId_idx` ON `event`(`requestId`);

-- Backfill. Each statement fills only rows whose requestId is still NULL and
-- writes no other column, so running them again changes nothing.
-- tests/db/event-request-link-backfill.test.ts runs them against sample rows.

-- 1. The entry a request created carries the request's signature: both paths
--    that create it (an exact name match, an admin's decision) reuse the
--    request's signatureKey, a random file name per request. This is the
--    lookup the undo used so far. An admin's restore takes the signature off
--    the entry and keeps it in previousSignatureKey (the migration before
--    this one), so a restored entry is found by that. Only the latest
--    removed signature is kept there: the original entry of a request,
--    restored, confirmed and restored again, carries neither and stays
--    unlinked.
UPDATE `event` `e`
JOIN `pending_vertretung_request` `r`
  ON (`r`.`signatureKey` = `e`.`signatureKey`
      OR `r`.`signatureKey` = `e`.`previousSignatureKey`)
 AND `r`.`substituteUserId` = `e`.`userId`
SET `e`.`requestId` = `r`.`id`
WHERE `e`.`requestId` IS NULL;

-- 2. Every later version of a linked entry. An admin's correction of a signed
--    entry is a new row that points at the one it replaces (replacesEventId),
--    and a confirmed correction can be corrected again. Versions an admin
--    moved to another Schulbegleiter are linked too; the undo leaves them
--    alone because it only withdraws the Schulbegleiter's own entries.
UPDATE `event` `e`
JOIN (
  WITH RECURSIVE `version` (`id`, `requestId`) AS (
    SELECT `id`, `requestId` FROM `event` WHERE `requestId` IS NOT NULL
    UNION ALL
    SELECT `n`.`id`, `v`.`requestId`
    FROM `event` `n`
    JOIN `version` `v` ON `n`.`replacesEventId` = `v`.`id`
    WHERE `n`.`requestId` IS NULL
  )
  SELECT `id`, `requestId` FROM `version`
) `v` ON `v`.`id` = `e`.`id`
SET `e`.`requestId` = `v`.`requestId`
WHERE `e`.`requestId` IS NULL;
