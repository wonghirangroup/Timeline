-- ตำแหน่งพื้นที่บนผังภาพ
ALTER TABLE `work_areas` ADD COLUMN `layout_x` INTEGER NULL, ADD COLUMN `layout_y` INTEGER NULL, ADD COLUMN `layout_w` INTEGER NULL, ADD COLUMN `layout_h` INTEGER NULL;
