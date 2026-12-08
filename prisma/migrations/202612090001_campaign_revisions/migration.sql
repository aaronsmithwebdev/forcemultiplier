CREATE TABLE "forcemultiplier"."CampaignRevision" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "content" JSONB NOT NULL,
  "label" TEXT,
  "createdBy" TEXT NOT NULL,
  "automatic" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignRevision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CampaignRevision_campaignId_createdAt_idx" ON "forcemultiplier"."CampaignRevision"("campaignId", "createdAt");
ALTER TABLE "forcemultiplier"."CampaignRevision" ADD CONSTRAINT "CampaignRevision_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "forcemultiplier"."Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "forcemultiplier"."CampaignRevision" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."CampaignRevision" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."CampaignRevision" FROM authenticated;
  END IF;
END $$;
ALTER TABLE "forcemultiplier"."CampaignRevision" ENABLE ROW LEVEL SECURITY;
