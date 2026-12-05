ALTER TABLE "forcemultiplier"."WorkspaceSettings" ADD COLUMN "audienceFreshnessDays" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "forcemultiplier"."CampaignSend" ADD COLUMN "refreshBeforeSend" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "forcemultiplier"."CampaignSend" ADD COLUMN "refreshRunIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
