-- แจ้งพนักงานครั้งเดียวเมื่อแอดมินเพิ่มวันพักร้อนให้ (ค้างไว้จนกดรับทราบ)
CREATE TABLE `vacation_notices` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `employee_id` VARCHAR(191) NOT NULL,
    `year` INT NOT NULL,
    `days` DOUBLE NOT NULL,
    `created_by` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `seen_at` DATETIME(3) NULL,
    PRIMARY KEY (`id`),
    INDEX `vacation_notices_tenant_id_employee_id_seen_at_idx` (`tenant_id`, `employee_id`, `seen_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
