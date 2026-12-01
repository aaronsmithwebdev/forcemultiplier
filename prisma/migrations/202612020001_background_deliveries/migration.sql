ALTER TABLE "forcemultiplier"."DeliveryRun"
  ADD COLUMN "background" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "DeliveryRun_background_status_createdAt_idx"
  ON "forcemultiplier"."DeliveryRun"("background", "status", "createdAt");
