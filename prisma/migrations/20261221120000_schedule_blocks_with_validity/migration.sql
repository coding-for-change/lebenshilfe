-- Stundenplan blocks that know who covers them, with validity periods (#516,
-- draft). Adds the tables of ScheduleBlock and its versions, covers and
-- exceptions (see schema.prisma), and fills them from schedule,
-- child_assignment and child_vertretung. Additive only: the old tables and
-- their rows stay, so this step can be rolled back by deploying the code
-- before it (which reads only the old tables); a later step drops them.

-- CreateTable
CREATE TABLE `schedule_block` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `weekday` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `schedule_block_childId_weekday_idx`(`childId`, `weekday`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_block_version` (
    `id` VARCHAR(191) NOT NULL,
    `blockId` VARCHAR(191) NOT NULL,
    `validFrom` DATE NULL,
    `validUntil` DATE NULL,
    `startTime` VARCHAR(191) NOT NULL,
    `endTime` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `schedule_block_version_blockId_idx`(`blockId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_block_cover` (
    `id` VARCHAR(191) NOT NULL,
    `blockId` VARCHAR(191) NOT NULL,
    `profileId` VARCHAR(191) NOT NULL,
    `validFrom` DATE NULL,
    `validUntil` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `schedule_block_cover_blockId_idx`(`blockId`),
    INDEX `schedule_block_cover_profileId_idx`(`profileId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_block_exception` (
    `id` VARCHAR(191) NOT NULL,
    `blockId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `startTime` VARCHAR(191) NULL,
    `endTime` VARCHAR(191) NULL,
    `cancelled` BOOLEAN NOT NULL DEFAULT false,
    `coverOverride` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `schedule_block_exception_date_idx`(`date`),
    UNIQUE INDEX `schedule_block_exception_blockId_date_key`(`blockId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_block_exception_cover` (
    `id` VARCHAR(191) NOT NULL,
    `exceptionId` VARCHAR(191) NOT NULL,
    `profileId` VARCHAR(191) NOT NULL,

    INDEX `schedule_block_exception_cover_profileId_idx`(`profileId`),
    UNIQUE INDEX `schedule_block_exception_cover_exceptionId_profileId_key`(`exceptionId`, `profileId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `schedule_block` ADD CONSTRAINT `schedule_block_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_block_version` ADD CONSTRAINT `schedule_block_version_blockId_fkey` FOREIGN KEY (`blockId`) REFERENCES `schedule_block`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_block_cover` ADD CONSTRAINT `schedule_block_cover_blockId_fkey` FOREIGN KEY (`blockId`) REFERENCES `schedule_block`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_block_cover` ADD CONSTRAINT `schedule_block_cover_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_block_exception` ADD CONSTRAINT `schedule_block_exception_blockId_fkey` FOREIGN KEY (`blockId`) REFERENCES `schedule_block`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_block_exception_cover` ADD CONSTRAINT `schedule_block_exception_cover_exceptionId_fkey` FOREIGN KEY (`exceptionId`) REFERENCES `schedule_block_exception`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_block_exception_cover` ADD CONSTRAINT `schedule_block_exception_cover_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Backfill (#516, expand step): today's Stundenplan, Zuweisungen and
-- Vertretungen as blocks valid since the beginning. The old tables keep
-- their rows; nothing is deleted or changed there.
--
-- Every statement inserts only rows that are not there yet, so running the
-- statements again changes nothing. tests/db/schedule-block-backfill.test.ts
-- runs them against sample rows; the test helpers and the dev seed run them
-- after writing old rows (scripts/plan-backfill.ts reads them from this
-- file: every statement that starts with INSERT).
--
-- Times are compared as text: they are stored as HH:MM, so "08:00" < "12:00".
-- WEEKDAY() is 0 for Monday, like the app's weekday.
-- ---------------------------------------------------------------------------

-- 1. Each Stundenplan block becomes a block with the same id ...
INSERT INTO `schedule_block` (`id`, `childId`, `weekday`, `createdAt`)
SELECT `s`.`id`, `s`.`childId`, `s`.`weekday`, `s`.`createdAt`
FROM `schedule` `s`
WHERE NOT EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `s`.`id`);

-- 2. ... with one version of its times, valid since the beginning and open-ended.
INSERT INTO `schedule_block_version`
  (`id`, `blockId`, `validFrom`, `validUntil`, `startTime`, `endTime`, `createdAt`)
SELECT `s`.`id`, `s`.`id`, NULL, NULL, `s`.`startTime`, `s`.`endTime`, `s`.`createdAt`
FROM `schedule` `s`
WHERE EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `s`.`id`)
  AND NOT EXISTS (SELECT 1 FROM `schedule_block_version` `v` WHERE `v`.`id` = `s`.`id`);

-- 3. A Zuweisung that overlaps no Stundenplan block of its child and weekday
--    (e.g. a weekday without Stundenplan) becomes a block of its own with the
--    Zuweisung's times, so its Schulbegleiter can still book that weekday.
--    Zuweisungen of one child and weekday with the same times share one block
--    (two people on one block), named after the first of them.
INSERT INTO `schedule_block` (`id`, `childId`, `weekday`, `createdAt`)
SELECT `g`.`id`, `g`.`childId`, `g`.`weekday`, `g`.`createdAt`
FROM (
  SELECT MIN(`a`.`id`) AS `id`, `a`.`childId`, `a`.`weekday`,
         MIN(`a`.`createdAt`) AS `createdAt`
  FROM `child_assignment` `a`
  WHERE NOT EXISTS (
    SELECT 1 FROM `schedule` `s`
    WHERE `s`.`childId` = `a`.`childId` AND `s`.`weekday` = `a`.`weekday`
      AND `s`.`startTime` < `a`.`endTime` AND `a`.`startTime` < `s`.`endTime`)
  GROUP BY `a`.`childId`, `a`.`weekday`, `a`.`startTime`, `a`.`endTime`
) `g`
WHERE NOT EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `g`.`id`);

-- 4. Their times, since the beginning and open-ended.
INSERT INTO `schedule_block_version`
  (`id`, `blockId`, `validFrom`, `validUntil`, `startTime`, `endTime`, `createdAt`)
SELECT `g`.`id`, `g`.`id`, NULL, NULL, `g`.`startTime`, `g`.`endTime`, `g`.`createdAt`
FROM (
  SELECT MIN(`a`.`id`) AS `id`, `a`.`startTime`, `a`.`endTime`,
         MIN(`a`.`createdAt`) AS `createdAt`
  FROM `child_assignment` `a`
  WHERE NOT EXISTS (
    SELECT 1 FROM `schedule` `s`
    WHERE `s`.`childId` = `a`.`childId` AND `s`.`weekday` = `a`.`weekday`
      AND `s`.`startTime` < `a`.`endTime` AND `a`.`startTime` < `s`.`endTime`)
  GROUP BY `a`.`childId`, `a`.`weekday`, `a`.`startTime`, `a`.`endTime`
) `g`
WHERE EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `g`.`id`)
  AND NOT EXISTS (SELECT 1 FROM `schedule_block_version` `v` WHERE `v`.`id` = `g`.`id`);

-- 5. Each Zuweisung's Schulbegleiter covers, since the beginning and
--    open-ended, every block of the child and weekday whose times overlap the
--    Zuweisung's (a Zuweisung over the whole day covers every block), or the
--    block of its own from step 3. Its own times are not kept: the block's
--    times count. One row per block and person.
INSERT INTO `schedule_block_cover`
  (`id`, `blockId`, `profileId`, `validFrom`, `validUntil`, `createdAt`)
SELECT UUID(), `x`.`blockId`, `x`.`profileId`, NULL, NULL, `x`.`createdAt`
FROM (
  SELECT `s`.`id` AS `blockId`, `a`.`profileId`, MIN(`a`.`createdAt`) AS `createdAt`
  FROM `child_assignment` `a`
  JOIN `schedule` `s`
    ON `s`.`childId` = `a`.`childId` AND `s`.`weekday` = `a`.`weekday`
   AND `s`.`startTime` < `a`.`endTime` AND `a`.`startTime` < `s`.`endTime`
  GROUP BY `s`.`id`, `a`.`profileId`
  UNION ALL
  SELECT (
      SELECT MIN(`a2`.`id`) FROM `child_assignment` `a2`
      WHERE `a2`.`childId` = `a`.`childId` AND `a2`.`weekday` = `a`.`weekday`
        AND `a2`.`startTime` = `a`.`startTime` AND `a2`.`endTime` = `a`.`endTime`
    ) AS `blockId`,
    `a`.`profileId`, MIN(`a`.`createdAt`) AS `createdAt`
  FROM `child_assignment` `a`
  WHERE NOT EXISTS (
    SELECT 1 FROM `schedule` `s`
    WHERE `s`.`childId` = `a`.`childId` AND `s`.`weekday` = `a`.`weekday`
      AND `s`.`startTime` < `a`.`endTime` AND `a`.`startTime` < `s`.`endTime`)
  GROUP BY `a`.`childId`, `a`.`weekday`, `a`.`startTime`, `a`.`endTime`, `a`.`profileId`
) `x`
WHERE EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `x`.`blockId`)
  AND NOT EXISTS (
    SELECT 1 FROM `schedule_block_cover` `c`
    WHERE `c`.`blockId` = `x`.`blockId` AND `c`.`profileId` = `x`.`profileId`);

-- 6. A Vertretung that overlaps no block of its child on its date (e.g. the
--    whole-day block 00:00-23:59 of a day without Stundenplan, or the old
--    times of a Stundenplan changed since) becomes a block of that date only,
--    with the Vertretung's times and nobody in the regular plan. Vertretungen
--    of one child and date with the same times share one block.
INSERT INTO `schedule_block` (`id`, `childId`, `weekday`, `createdAt`)
SELECT `g`.`id`, `g`.`childId`, WEEKDAY(`g`.`date`), `g`.`createdAt`
FROM (
  SELECT MIN(`v`.`id`) AS `id`, `v`.`childId`, `v`.`date`,
         MIN(`v`.`createdAt`) AS `createdAt`
  FROM `child_vertretung` `v`
  WHERE NOT EXISTS (
    SELECT 1 FROM `schedule_block` `b`
    JOIN `schedule_block_version` `ver` ON `ver`.`blockId` = `b`.`id`
    WHERE `b`.`childId` = `v`.`childId` AND `b`.`weekday` = WEEKDAY(`v`.`date`)
      AND `ver`.`validFrom` IS NULL
      AND `ver`.`startTime` < `v`.`endTime` AND `v`.`startTime` < `ver`.`endTime`)
  GROUP BY `v`.`childId`, `v`.`date`, `v`.`startTime`, `v`.`endTime`
) `g`
WHERE NOT EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `g`.`id`);

-- 7. Their times, valid on that date only.
INSERT INTO `schedule_block_version`
  (`id`, `blockId`, `validFrom`, `validUntil`, `startTime`, `endTime`, `createdAt`)
SELECT `g`.`id`, `g`.`id`, `g`.`date`, `g`.`date`, `g`.`startTime`, `g`.`endTime`, `g`.`createdAt`
FROM (
  SELECT MIN(`v`.`id`) AS `id`, `v`.`date`, `v`.`startTime`, `v`.`endTime`,
         MIN(`v`.`createdAt`) AS `createdAt`
  FROM `child_vertretung` `v`
  WHERE NOT EXISTS (
    SELECT 1 FROM `schedule_block` `b`
    JOIN `schedule_block_version` `ver` ON `ver`.`blockId` = `b`.`id`
    WHERE `b`.`childId` = `v`.`childId` AND `b`.`weekday` = WEEKDAY(`v`.`date`)
      AND `ver`.`validFrom` IS NULL
      AND `ver`.`startTime` < `v`.`endTime` AND `v`.`startTime` < `ver`.`endTime`)
  GROUP BY `v`.`childId`, `v`.`date`, `v`.`startTime`, `v`.`endTime`
) `g`
WHERE EXISTS (SELECT 1 FROM `schedule_block` `b` WHERE `b`.`id` = `g`.`id`)
  AND NOT EXISTS (SELECT 1 FROM `schedule_block_version` `x` WHERE `x`.`id` = `g`.`id`);

-- 8. Each Vertretung becomes an exception of its date on every block it
--    overlaps (a block of the regular plan, or its own block from step 6):
--    the substitute replaces the regular people that day. The exception keeps
--    the block's times; a past Vertretung whose times differ from today's
--    Stundenplan keeps them only in the old table.
INSERT INTO `schedule_block_exception`
  (`id`, `blockId`, `date`, `startTime`, `endTime`, `cancelled`, `coverOverride`, `createdAt`)
SELECT UUID(), `m`.`blockId`, `m`.`date`, NULL, NULL, false, true, `m`.`createdAt`
FROM (
  SELECT `b`.`id` AS `blockId`, `v`.`date`, MIN(`v`.`createdAt`) AS `createdAt`
  FROM `child_vertretung` `v`
  JOIN `schedule_block` `b`
    ON `b`.`childId` = `v`.`childId` AND `b`.`weekday` = WEEKDAY(`v`.`date`)
  JOIN `schedule_block_version` `ver` ON `ver`.`blockId` = `b`.`id`
  WHERE (`ver`.`validFrom` IS NULL
         AND `ver`.`startTime` < `v`.`endTime` AND `v`.`startTime` < `ver`.`endTime`)
     OR (`ver`.`validFrom` = `v`.`date` AND `b`.`id` = (
           SELECT MIN(`v2`.`id`) FROM `child_vertretung` `v2`
           WHERE `v2`.`childId` = `v`.`childId` AND `v2`.`date` = `v`.`date`
             AND `v2`.`startTime` = `v`.`startTime` AND `v2`.`endTime` = `v`.`endTime`))
  GROUP BY `b`.`id`, `v`.`date`
) `m`
WHERE NOT EXISTS (
  SELECT 1 FROM `schedule_block_exception` `e`
  WHERE `e`.`blockId` = `m`.`blockId` AND `e`.`date` = `m`.`date`);

-- 9. The substitutes of each exception: every substitute of a Vertretung on
--    that block and date. Two substitutes of one date and block (stored
--    before #516) both stay.
INSERT INTO `schedule_block_exception_cover` (`id`, `exceptionId`, `profileId`)
SELECT UUID(), `m`.`exceptionId`, `m`.`profileId`
FROM (
  SELECT DISTINCT `e`.`id` AS `exceptionId`, `v`.`substituteProfileId` AS `profileId`
  FROM `child_vertretung` `v`
  JOIN `schedule_block` `b`
    ON `b`.`childId` = `v`.`childId` AND `b`.`weekday` = WEEKDAY(`v`.`date`)
  JOIN `schedule_block_version` `ver` ON `ver`.`blockId` = `b`.`id`
  JOIN `schedule_block_exception` `e` ON `e`.`blockId` = `b`.`id` AND `e`.`date` = `v`.`date`
  WHERE (`ver`.`validFrom` IS NULL
         AND `ver`.`startTime` < `v`.`endTime` AND `v`.`startTime` < `ver`.`endTime`)
     OR (`ver`.`validFrom` = `v`.`date` AND `b`.`id` = (
           SELECT MIN(`v2`.`id`) FROM `child_vertretung` `v2`
           WHERE `v2`.`childId` = `v`.`childId` AND `v2`.`date` = `v`.`date`
             AND `v2`.`startTime` = `v`.`startTime` AND `v2`.`endTime` = `v`.`endTime`))
) `m`
WHERE NOT EXISTS (
  SELECT 1 FROM `schedule_block_exception_cover` `c`
  WHERE `c`.`exceptionId` = `m`.`exceptionId` AND `c`.`profileId` = `m`.`profileId`);
