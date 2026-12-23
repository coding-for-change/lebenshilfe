-- A Vertretung records which Schulbegleiter it replaces.

-- AlterTable
ALTER TABLE `child_vertretung` ADD COLUMN `replacedProfileId` VARCHAR(191) NULL;

-- A Vertretung replaces the one Schulbegleiter assigned on its weekday
-- (WEEKDAY: Monday = 0, like `weekday`). With several or none it stays null:
-- it replaces everyone that day, as before.
UPDATE `child_vertretung` AS v
JOIN (
  SELECT v2.`id` AS `vertretungId`, MIN(a.`profileId`) AS `profileId`
  FROM `child_vertretung` AS v2
  JOIN `child_assignment` AS a
    ON a.`childId` = v2.`childId` AND a.`weekday` = WEEKDAY(v2.`date`)
  GROUP BY v2.`id`
  HAVING COUNT(DISTINCT a.`profileId`) = 1
) AS one ON one.`vertretungId` = v.`id`
SET v.`replacedProfileId` = one.`profileId`;

-- CreateIndex
CREATE INDEX `child_vertretung_replacedProfileId_idx` ON `child_vertretung`(`replacedProfileId`);

-- AddForeignKey
ALTER TABLE `child_vertretung` ADD CONSTRAINT `child_vertretung_replacedProfileId_fkey` FOREIGN KEY (`replacedProfileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
