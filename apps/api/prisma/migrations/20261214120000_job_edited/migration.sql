-- When the startup last changed a posted job beyond its dates: its scope,
-- budget, milestones or KPIs. Specialists who applied before that see a
-- notice; null means the job still says what it said when posted.
ALTER TABLE "jobs" ADD COLUMN "edited_at" TIMESTAMP(3);
