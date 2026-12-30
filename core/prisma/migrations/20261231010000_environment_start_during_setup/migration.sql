-- Whether an environment's tasks start their agent while its scripts still run.
ALTER TABLE "Environment" ADD COLUMN "startDuringSetup" BOOLEAN NOT NULL DEFAULT false;
