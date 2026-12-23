-- Drops the Tandem flag of an assignment (#453). It was only a label in the
-- admin calendar and on the map, and the app stopped using it in the release
-- before this one. Two Schulbegleiter with one child at the same time stay
-- possible: each has an assignment of their own, as before.
-- AlterTable
ALTER TABLE `child_assignment` DROP COLUMN `tandem`;
