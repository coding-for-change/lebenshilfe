-- Zuweisungen: weekly versions (valid from a date) and per-date changes, per
-- Schulbegleiter and child, like the Stundenplan. Existing ChildAssignment
-- rows become the blocks of one version per (child, Schulbegleiter) that is
-- valid from 2000-01-01, so nothing changes for existing data.
-- A Vertretung records which Schulbegleiter it replaces.

-- AlterTable (nullable first, filled below, then made required)
ALTER TABLE `child_assignment` ADD COLUMN `planId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `child_vertretung` ADD COLUMN `replacedProfileId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `assignment_plan` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `profileId` VARCHAR(191) NOT NULL,
    `validFrom` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `assignment_plan_profileId_validFrom_idx`(`profileId`, `validFrom`),
    UNIQUE INDEX `assignment_plan_childId_profileId_validFrom_key`(`childId`, `profileId`, `validFrom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assignment_day` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `profileId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `assignment_day_profileId_date_idx`(`profileId`, `date`),
    UNIQUE INDEX `assignment_day_childId_profileId_date_key`(`childId`, `profileId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assignment_day_block` (
    `id` VARCHAR(191) NOT NULL,
    `dayId` VARCHAR(191) NOT NULL,
    `startTime` VARCHAR(191) NOT NULL,
    `endTime` VARCHAR(191) NOT NULL,

    INDEX `assignment_day_block_dayId_idx`(`dayId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Migrate existing data: one version per (child, Schulbegleiter) with
-- Zuweisungen. The id is derived from the first row's id, which is unique.
INSERT INTO `assignment_plan` (`id`, `childId`, `profileId`, `validFrom`, `createdAt`)
SELECT CONCAT('aplan_', MIN(`id`)), `childId`, `profileId`, '2000-01-01', CURRENT_TIMESTAMP(3)
FROM `child_assignment`
GROUP BY `childId`, `profileId`;

UPDATE `child_assignment` AS a
JOIN `assignment_plan` AS p
  ON p.`childId` = a.`childId` AND p.`profileId` = a.`profileId`
SET a.`planId` = p.`id`;

ALTER TABLE `child_assignment` MODIFY `planId` VARCHAR(191) NOT NULL;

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
CREATE INDEX `child_assignment_planId_idx` ON `child_assignment`(`planId`);

-- CreateIndex
CREATE INDEX `child_vertretung_replacedProfileId_idx` ON `child_vertretung`(`replacedProfileId`);

-- AddForeignKey
ALTER TABLE `child_assignment` ADD CONSTRAINT `child_assignment_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `assignment_plan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_plan` ADD CONSTRAINT `assignment_plan_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_plan` ADD CONSTRAINT `assignment_plan_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_day` ADD CONSTRAINT `assignment_day_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_day` ADD CONSTRAINT `assignment_day_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_day_block` ADD CONSTRAINT `assignment_day_block_dayId_fkey` FOREIGN KEY (`dayId`) REFERENCES `assignment_day`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `child_vertretung` ADD CONSTRAINT `child_vertretung_replacedProfileId_fkey` FOREIGN KEY (`replacedProfileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
