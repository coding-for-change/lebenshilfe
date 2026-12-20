-- Stundenplan: weekly plan versions (valid from a date) and per-date overrides.
-- Existing Schedule rows become the blocks of one version per child that is
-- valid from 2000-01-01, so nothing changes for existing data.

-- AlterTable (nullable first, filled below, then made required)
ALTER TABLE `schedule` ADD COLUMN `planId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `schedule_plan` (
    `id` VARCHAR(191) NOT NULL,
    `childId` VARCHAR(191) NOT NULL,
    `validFrom` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `schedule_plan_childId_validFrom_key`(`childId`, `validFrom`),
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

-- Migrate existing data: one plan version per child that has Schedule rows.
INSERT INTO `schedule_plan` (`id`, `childId`, `validFrom`, `createdAt`)
SELECT CONCAT('plan_', `childId`), `childId`, '2000-01-01', CURRENT_TIMESTAMP(3)
FROM `schedule`
GROUP BY `childId`;

UPDATE `schedule` SET `planId` = CONCAT('plan_', `childId`);

ALTER TABLE `schedule` MODIFY `planId` VARCHAR(191) NOT NULL;

-- CreateIndex
CREATE INDEX `schedule_planId_idx` ON `schedule`(`planId`);

-- AddForeignKey
ALTER TABLE `schedule_plan` ADD CONSTRAINT `schedule_plan_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule` ADD CONSTRAINT `schedule_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `schedule_plan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_day` ADD CONSTRAINT `schedule_day_childId_fkey` FOREIGN KEY (`childId`) REFERENCES `child`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_day_block` ADD CONSTRAINT `schedule_day_block_dayId_fkey` FOREIGN KEY (`dayId`) REFERENCES `schedule_day`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
