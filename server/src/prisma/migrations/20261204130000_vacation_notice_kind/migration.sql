-- แยกชนิดรายการแจ้ง: ADD = แอดมินเพิ่มวันให้ · ANNUAL = ตั้งพักร้อนปีใหม่ตามอายุงาน
ALTER TABLE `vacation_notices` ADD COLUMN `kind` VARCHAR(16) NOT NULL DEFAULT 'ADD';
