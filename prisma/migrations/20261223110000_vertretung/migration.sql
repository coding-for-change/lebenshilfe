-- A Vertretung names whom it replaces, and stores times only when it covers
-- a part of that person's time.
--
-- An expand step, like plan_versions: a new table, filled from
-- `child_vertretung` and `child_assignment`, which stay as they are.

-- CreateTable
CREATE TABLE `vertretung` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `replacedProfileId` VARCHAR(191) NOT NULL,
    `substituteProfileId` VARCHAR(191) NOT NULL,
    `startTime` VARCHAR(191) NULL,
    `endTime` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `vertretung_childId_date_idx`(`childId`, `date`),
    INDEX `vertretung_date_idx`(`date`),
    INDEX `vertretung_substituteProfileId_date_idx`(`substituteProfileId`, `date`),
    INDEX `vertretung_replacedProfileId_date_idx`(`replacedProfileId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The old Vertretungen: one row per time block of a child, date and
-- substitute. `whole` = no times of their own: they were the child's
-- Stundenplan of that weekday, or 00:00–23:59 (no Stundenplan then).
-- Left out: those a Schulbegleiter reported themselves. Their signed entry is
-- the Vertretung.
CREATE TABLE `_old_vertretung` AS
SELECT
  MIN(v.`id`) AS `id`,
  v.`childId`,
  v.`date`,
  v.`substituteProfileId`,
  MIN(v.`createdAt`) AS `createdAt`,
  (
    MAX(v.`startTime` = '00:00' AND v.`endTime` = '23:59') = 1
    OR COALESCE(
      GROUP_CONCAT(DISTINCT CONCAT(v.`startTime`, '-', v.`endTime`) ORDER BY v.`startTime`, v.`endTime`) = (
        SELECT GROUP_CONCAT(DISTINCT CONCAT(s.`startTime`, '-', s.`endTime`) ORDER BY s.`startTime`, s.`endTime`)
        FROM `schedule` AS s
        WHERE s.`childId` = v.`childId` AND s.`weekday` = WEEKDAY(v.`date`)
      ),
      FALSE
    )
  ) AS `whole`
FROM `child_vertretung` AS v
JOIN `school_assistant_profile` AS sub ON sub.`id` = v.`substituteProfileId`
WHERE NOT EXISTS (
  SELECT 1
  FROM `pending_vertretung_request` AS r
  WHERE r.`kind` = 'VERTRETUNG'
    AND r.`status` = 'RESOLVED'
    AND r.`substituteUserId` = sub.`userId`
    AND r.`date` = v.`date`
    AND COALESCE(r.`resolvedChildId`, r.`matchedChildId`) = v.`childId`
)
GROUP BY v.`childId`, v.`date`, v.`substituteProfileId`;

-- Whoever is assigned on that weekday is replaced: one row each. (WEEKDAY:
-- Monday = 0, like `weekday`.)
INSERT INTO `vertretung` (`id`, `childId`, `date`, `replacedProfileId`, `substituteProfileId`, `startTime`, `endTime`, `createdAt`, `updatedAt`)
SELECT CONCAT('vt_', o.`id`, '_', a.`profileId`), o.`childId`, o.`date`, a.`profileId`, o.`substituteProfileId`, NULL, NULL, o.`createdAt`, o.`createdAt`
FROM `_old_vertretung` AS o
JOIN (SELECT DISTINCT `childId`, `weekday`, `profileId` FROM `child_assignment`) AS a
  ON a.`childId` = o.`childId`
  AND a.`weekday` = WEEKDAY(o.`date`)
  AND a.`profileId` <> o.`substituteProfileId`
WHERE o.`whole`;

-- Times that differ from the Stundenplan are kept: one row per block.
INSERT INTO `vertretung` (`id`, `childId`, `date`, `replacedProfileId`, `substituteProfileId`, `startTime`, `endTime`, `createdAt`, `updatedAt`)
SELECT CONCAT('vt_', v.`id`, '_', a.`profileId`), v.`childId`, v.`date`, a.`profileId`, v.`substituteProfileId`, v.`startTime`, v.`endTime`, v.`createdAt`, v.`createdAt`
FROM `_old_vertretung` AS o
JOIN `child_vertretung` AS v
  ON v.`childId` = o.`childId`
  AND v.`date` = o.`date`
  AND v.`substituteProfileId` = o.`substituteProfileId`
JOIN (SELECT DISTINCT `childId`, `weekday`, `profileId` FROM `child_assignment`) AS a
  ON a.`childId` = v.`childId`
  AND a.`weekday` = WEEKDAY(v.`date`)
  AND a.`profileId` <> v.`substituteProfileId`
WHERE NOT o.`whole`;

-- Nobody to replace: the substitute is simply there that day.
INSERT INTO `assignment_day` (`id`, `childId`, `profileId`, `date`, `createdAt`, `updatedAt`)
SELECT CONCAT('vt_', o.`id`), o.`childId`, o.`substituteProfileId`, o.`date`, o.`createdAt`, o.`createdAt`
FROM `_old_vertretung` AS o
WHERE NOT EXISTS (
  SELECT 1
  FROM `child_assignment` AS a
  WHERE a.`childId` = o.`childId`
    AND a.`weekday` = WEEKDAY(o.`date`)
    AND a.`profileId` <> o.`substituteProfileId`
);

INSERT INTO `assignment_day_block` (`id`, `dayId`, `startTime`, `endTime`)
SELECT CONCAT('vt_', v.`id`), d.`id`, IF(o.`whole`, NULL, v.`startTime`), IF(o.`whole`, NULL, v.`endTime`)
FROM `_old_vertretung` AS o
JOIN `assignment_day` AS d ON d.`id` = CONCAT('vt_', o.`id`)
JOIN `child_vertretung` AS v
  ON v.`childId` = o.`childId`
  AND v.`date` = o.`date`
  AND v.`substituteProfileId` = o.`substituteProfileId`
WHERE NOT o.`whole` OR v.`id` = o.`id`;

DROP TABLE `_old_vertretung`;

-- AddForeignKey
ALTER TABLE `vertretung` ADD CONSTRAINT `vertretung_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `vertretung` ADD CONSTRAINT `vertretung_replacedProfileId_fkey` FOREIGN KEY (`replacedProfileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `vertretung` ADD CONSTRAINT `vertretung_substituteProfileId_fkey` FOREIGN KEY (`substituteProfileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
