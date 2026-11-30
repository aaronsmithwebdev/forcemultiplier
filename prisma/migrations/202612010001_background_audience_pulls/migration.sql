ALTER TABLE "forcemultiplier"."PullRun"
  ADD COLUMN "background" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pauseRequested" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "PullRun_background_status_createdAt_idx"
  ON "forcemultiplier"."PullRun"("background", "status", "createdAt");
