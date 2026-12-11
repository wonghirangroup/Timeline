-- นโยบายบริษัท: ผ่านโปรเมื่อครบกี่เดือน (null = ไม่ตั้ง)
ALTER TABLE `tenants` ADD COLUMN `probation_months` INTEGER NULL;
