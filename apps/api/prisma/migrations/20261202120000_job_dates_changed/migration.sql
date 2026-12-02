-- When the startup last moved the dates of a posted job. Specialists who
-- applied before that see a notice; null means the dates are the posted ones.
ALTER TABLE "jobs" ADD COLUMN "dates_changed_at" TIMESTAMP(3);
