-- Stundenplan and Zuweisungen with a history per weekday ("gültig ab"), and
-- changes of a single date.
--
-- An expand step: only new tables. The rows of `schedule` and
-- `child_assignment` are copied into them as versions valid from 2000-01-01,
-- so nothing changes for existing data, and the old tables stay as they are.
-- The previous version of the app can be deployed again and reads them;
-- changes made since then are not in them. A later clean-up drops them.

-- CreateTable
CREATE TABLE `schedule_plan` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `weekday` INTEGER NOT NULL,
    `validFrom` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `schedule_plan_childId_weekday_validFrom_key`(`childId`, `weekday`, `validFrom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_plan_block` (
    `id` VARCHAR(191) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `startTime` VARCHAR(191) NOT NULL,
    `endTime` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `schedule_plan_block_planId_idx`(`planId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_day` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `schedule_day_childId_date_key`(`childId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_day_block` (
    `id` VARCHAR(191) NOT NULL,
    `dayId` VARCHAR(191) NOT NULL,
    `startTime` VARCHAR(191) NOT NULL,
    `endTime` VARCHAR(191) NOT NULL,

    INDEX `schedule_day_block_dayId_idx`(`dayId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assignment_plan` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `profileId` VARCHAR(191) NOT NULL,
    `weekday` INTEGER NOT NULL,
    `validFrom` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `assignment_plan_profileId_validFrom_idx`(`profileId`, `validFrom`),
    UNIQUE INDEX `assignment_plan_childId_profileId_weekday_validFrom_key`(`childId`, `profileId`, `weekday`, `validFrom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assignment_plan_block` (
    `id` VARCHAR(191) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `startTime` VARCHAR(191) NULL,
    `endTime` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `assignment_plan_block_planId_idx`(`planId`),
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
    `startTime` VARCHAR(191) NULL,
    `endTime` VARCHAR(191) NULL,

    INDEX `assignment_day_block_dayId_idx`(`dayId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Copy the Stundenplan: one version per child and weekday. A version's id
-- comes from its first row's id, which is unique; blocks keep their ids.
INSERT INTO `schedule_plan` (`id`, `childId`, `weekday`, `validFrom`, `createdAt`)
SELECT CONCAT('plan_', MIN(`id`)), `childId`, `weekday`, '2000-01-01', MIN(`createdAt`)
FROM `schedule`
GROUP BY `childId`, `weekday`;

INSERT INTO `schedule_plan_block` (`id`, `planId`, `startTime`, `endTime`, `createdAt`)
SELECT s.`id`, p.`id`, s.`startTime`, s.`endTime`, s.`createdAt`
FROM `schedule` AS s
JOIN `schedule_plan` AS p ON p.`childId` = s.`childId` AND p.`weekday` = s.`weekday`;

-- Copy the Zuweisungen: one version per child, Schulbegleiter and weekday.
-- 00:00–23:59 stood for "the whole Stundenplan": no times now.
INSERT INTO `assignment_plan` (`id`, `childId`, `profileId`, `weekday`, `validFrom`, `createdAt`)
SELECT CONCAT('plan_', MIN(`id`)), `childId`, `profileId`, `weekday`, '2000-01-01', MIN(`createdAt`)
FROM `child_assignment`
GROUP BY `childId`, `profileId`, `weekday`;

INSERT INTO `assignment_plan_block` (`id`, `planId`, `startTime`, `endTime`, `createdAt`)
SELECT
  a.`id`,
  p.`id`,
  IF(a.`startTime` = '00:00' AND a.`endTime` = '23:59', NULL, a.`startTime`),
  IF(a.`startTime` = '00:00' AND a.`endTime` = '23:59', NULL, a.`endTime`),
  a.`createdAt`
FROM `child_assignment` AS a
JOIN `assignment_plan` AS p
  ON p.`childId` = a.`childId`
  AND p.`profileId` = a.`profileId`
  AND p.`weekday` = a.`weekday`;

-- AddForeignKey
ALTER TABLE `schedule_plan` ADD CONSTRAINT `schedule_plan_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_plan_block` ADD CONSTRAINT `schedule_plan_block_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `schedule_plan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_day` ADD CONSTRAINT `schedule_day_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_day_block` ADD CONSTRAINT `schedule_day_block_dayId_fkey` FOREIGN KEY (`dayId`) REFERENCES `schedule_day`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_plan` ADD CONSTRAINT `assignment_plan_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_plan` ADD CONSTRAINT `assignment_plan_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_plan_block` ADD CONSTRAINT `assignment_plan_block_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `assignment_plan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_day` ADD CONSTRAINT `assignment_day_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_day` ADD CONSTRAINT `assignment_day_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `school_assistant_profile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assignment_day_block` ADD CONSTRAINT `assignment_day_block_dayId_fkey` FOREIGN KEY (`dayId`) REFERENCES `assignment_day`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
