ALTER TABLE "forcemultiplier"."CampaignRecipient"
  ADD COLUMN "trackingKey" TEXT,
  ADD COLUMN "deliveredAt" TIMESTAMP(3),
  ADD COLUMN "bouncedAt" TIMESTAMP(3),
  ADD COLUMN "bounceType" TEXT,
  ADD COLUMN "bounceDetail" TEXT,
  ADD COLUMN "complainedAt" TIMESTAMP(3),
  ADD COLUMN "unsubscribedAt" TIMESTAMP(3),
  ADD COLUMN "openedAt" TIMESTAMP(3),
  ADD COLUMN "openSource" TEXT,
  ADD COLUMN "proxyOpenedAt" TIMESTAMP(3),
  ADD COLUMN "clickedAt" TIMESTAMP(3),
  ADD COLUMN "botClickedAt" TIMESTAMP(3),
  ADD COLUMN "openCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "proxyOpenCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clickCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "botClickCount" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "CampaignRecipient_sendId_trackingKey_key"
  ON "forcemultiplier"."CampaignRecipient"("sendId", "trackingKey");

CREATE INDEX "CampaignRecipient_providerEmailId_idx"
  ON "forcemultiplier"."CampaignRecipient"("providerEmailId");

CREATE TABLE "forcemultiplier"."CampaignLink" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sendId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "url" TEXT NOT NULL,
  "label" TEXT NOT NULL DEFAULT '',
  "dynamicField" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignLink_sendId_fkey"
    FOREIGN KEY ("sendId") REFERENCES "forcemultiplier"."CampaignSend"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CampaignLink_sendId_url_key"
  ON "forcemultiplier"."CampaignLink"("sendId", "url");
CREATE INDEX "CampaignLink_sendId_position_idx"
  ON "forcemultiplier"."CampaignLink"("sendId", "position");

CREATE TABLE "forcemultiplier"."CampaignTrackingEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sendId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "linkId" TEXT,
  "kind" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "classification" TEXT NOT NULL,
  "reason" TEXT,
  "userAgent" TEXT,
  "ipHash" TEXT,
  "ipPrefix" TEXT,
  "dedupeKey" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignTrackingEvent_sendId_fkey"
    FOREIGN KEY ("sendId") REFERENCES "forcemultiplier"."CampaignSend"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampaignTrackingEvent_linkId_fkey"
    FOREIGN KEY ("linkId") REFERENCES "forcemultiplier"."CampaignLink"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CampaignTrackingEvent_dedupeKey_key"
  ON "forcemultiplier"."CampaignTrackingEvent"("dedupeKey");
CREATE INDEX "CampaignTrackingEvent_sendId_kind_classification_idx"
  ON "forcemultiplier"."CampaignTrackingEvent"("sendId", "kind", "classification");
CREATE INDEX "CampaignTrackingEvent_sendId_email_kind_occurredAt_idx"
  ON "forcemultiplier"."CampaignTrackingEvent"("sendId", "email", "kind", "occurredAt");
CREATE INDEX "CampaignTrackingEvent_sendId_linkId_classification_idx"
  ON "forcemultiplier"."CampaignTrackingEvent"("sendId", "linkId", "classification");
CREATE INDEX "CampaignTrackingEvent_sendId_ipHash_kind_occurredAt_idx"
  ON "forcemultiplier"."CampaignTrackingEvent"("sendId", "ipHash", "kind", "occurredAt");

CREATE TABLE "forcemultiplier"."TrackingIpFeed" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "cidrs" TEXT NOT NULL,
  "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

DO $$ BEGIN
  ALTER TABLE "forcemultiplier"."CampaignLink" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE "forcemultiplier"."CampaignLink" FROM PUBLIC;
  ALTER TABLE "forcemultiplier"."CampaignTrackingEvent" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE "forcemultiplier"."CampaignTrackingEvent" FROM PUBLIC;
  ALTER TABLE "forcemultiplier"."TrackingIpFeed" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE "forcemultiplier"."TrackingIpFeed" FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."CampaignLink" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."CampaignTrackingEvent" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."TrackingIpFeed" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."CampaignLink" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."CampaignTrackingEvent" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."TrackingIpFeed" FROM authenticated;
  END IF;
END $$;
