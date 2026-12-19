CREATE TABLE "forcemultiplier"."Journey" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'draft',
  "orgId" TEXT NOT NULL,
  "reentryPolicy" TEXT NOT NULL DEFAULT 'once_ever',
  "reentryCooldownDays" INTEGER,
  "activeVersionId" TEXT,
  "draftVersionId" TEXT,
  "lastEvaluatedAt" TIMESTAMP(3),
  "evaluatorLeaseUntil" TIMESTAMP(3),
  "lastError" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Journey_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyVersion" (
  "id" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "versionNumber" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "trigger" JSONB NOT NULL,
  "entryStepId" TEXT,
  "steps" JSONB NOT NULL DEFAULT '[]',
  "exitRules" JSONB NOT NULL DEFAULT '{}',
  "goal" JSONB,
  "sendWindow" JSONB,
  "publishedAt" TIMESTAMP(3),
  "publishedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JourneyVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyEmail" (
  "id" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "stepId" TEXT NOT NULL,
  "name" TEXT NOT NULL DEFAULT 'Email',
  "content" JSONB NOT NULL,
  "subject" TEXT NOT NULL DEFAULT '',
  "preheader" TEXT NOT NULL DEFAULT '',
  "fromName" TEXT NOT NULL DEFAULT '',
  "fromEmail" TEXT NOT NULL DEFAULT '',
  "replyToEmail" TEXT NOT NULL DEFAULT '',
  "serviceNotice" BOOLEAN NOT NULL DEFAULT false,
  "preferenceCategoryId" TEXT,
  "preferenceExclusionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "footerId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JourneyEmail_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyEnrollment" (
  "id" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "personId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "enrollmentKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "currentStepId" TEXT,
  "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseUntil" TIMESTAMP(3),
  "context" JSONB NOT NULL DEFAULT '{}',
  "isTest" BOOLEAN NOT NULL DEFAULT false,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "enteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "exitReason" TEXT,
  "goalAchievedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JourneyEnrollment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyStepLog" (
  "id" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "enrollmentId" TEXT NOT NULL,
  "stepId" TEXT NOT NULL,
  "stepType" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "detail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JourneyStepLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyDelivery" (
  "id" TEXT NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'email',
  "journeyId" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "enrollmentId" TEXT NOT NULL,
  "stepId" TEXT NOT NULL,
  "personId" TEXT NOT NULL,
  "toAddress" TEXT NOT NULL,
  "subject" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'queued',
  "provider" TEXT NOT NULL DEFAULT 'mailgun',
  "providerMessageId" TEXT,
  "messageId" TEXT,
  "trackingKey" TEXT NOT NULL,
  "sentAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "bouncedAt" TIMESTAMP(3),
  "bounceType" TEXT,
  "bounceDetail" TEXT,
  "complainedAt" TIMESTAMP(3),
  "unsubscribedAt" TIMESTAMP(3),
  "openedAt" TIMESTAMP(3),
  "openSource" TEXT,
  "proxyOpenedAt" TIMESTAMP(3),
  "clickedAt" TIMESTAMP(3),
  "botClickedAt" TIMESTAMP(3),
  "openCount" INTEGER NOT NULL DEFAULT 0,
  "proxyOpenCount" INTEGER NOT NULL DEFAULT 0,
  "clickCount" INTEGER NOT NULL DEFAULT 0,
  "botClickCount" INTEGER NOT NULL DEFAULT 0,
  "lastEventAt" TIMESTAMP(3),
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JourneyDelivery_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyLink" (
  "id" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "stepId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "url" TEXT NOT NULL,
  "label" TEXT NOT NULL DEFAULT '',
  "dynamicField" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JourneyLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forcemultiplier"."JourneyTrackingEvent" (
  "id" TEXT NOT NULL,
  "deliveryId" TEXT NOT NULL,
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
  CONSTRAINT "JourneyTrackingEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Journey_status_updatedAt_idx" ON "forcemultiplier"."Journey"("status", "updatedAt");
CREATE INDEX "Journey_orgId_status_idx" ON "forcemultiplier"."Journey"("orgId", "status");

CREATE UNIQUE INDEX "JourneyVersion_journeyId_versionNumber_key" ON "forcemultiplier"."JourneyVersion"("journeyId", "versionNumber");
CREATE INDEX "JourneyVersion_journeyId_status_idx" ON "forcemultiplier"."JourneyVersion"("journeyId", "status");

CREATE UNIQUE INDEX "JourneyEmail_versionId_stepId_key" ON "forcemultiplier"."JourneyEmail"("versionId", "stepId");
CREATE INDEX "JourneyEmail_journeyId_idx" ON "forcemultiplier"."JourneyEmail"("journeyId");
CREATE INDEX "JourneyEmail_footerId_idx" ON "forcemultiplier"."JourneyEmail"("footerId");

CREATE UNIQUE INDEX "JourneyEnrollment_journeyId_enrollmentKey_key" ON "forcemultiplier"."JourneyEnrollment"("journeyId", "enrollmentKey");
CREATE INDEX "JourneyEnrollment_status_nextRunAt_idx" ON "forcemultiplier"."JourneyEnrollment"("status", "nextRunAt");
CREATE INDEX "JourneyEnrollment_journeyId_status_enteredAt_idx" ON "forcemultiplier"."JourneyEnrollment"("journeyId", "status", "enteredAt");
CREATE INDEX "JourneyEnrollment_journeyId_personId_enteredAt_idx" ON "forcemultiplier"."JourneyEnrollment"("journeyId", "personId", "enteredAt");
CREATE INDEX "JourneyEnrollment_personId_idx" ON "forcemultiplier"."JourneyEnrollment"("personId");

CREATE INDEX "JourneyStepLog_enrollmentId_createdAt_idx" ON "forcemultiplier"."JourneyStepLog"("enrollmentId", "createdAt");
CREATE INDEX "JourneyStepLog_journeyId_versionId_stepId_outcome_idx" ON "forcemultiplier"."JourneyStepLog"("journeyId", "versionId", "stepId", "outcome");

CREATE UNIQUE INDEX "JourneyDelivery_enrollmentId_stepId_key" ON "forcemultiplier"."JourneyDelivery"("enrollmentId", "stepId");
CREATE INDEX "JourneyDelivery_journeyId_versionId_stepId_idx" ON "forcemultiplier"."JourneyDelivery"("journeyId", "versionId", "stepId");
CREATE INDEX "JourneyDelivery_toAddress_idx" ON "forcemultiplier"."JourneyDelivery"("toAddress");
CREATE INDEX "JourneyDelivery_personId_idx" ON "forcemultiplier"."JourneyDelivery"("personId");
CREATE INDEX "JourneyDelivery_providerMessageId_idx" ON "forcemultiplier"."JourneyDelivery"("providerMessageId");

CREATE UNIQUE INDEX "JourneyLink_versionId_stepId_url_key" ON "forcemultiplier"."JourneyLink"("versionId", "stepId", "url");
CREATE INDEX "JourneyLink_versionId_stepId_position_idx" ON "forcemultiplier"."JourneyLink"("versionId", "stepId", "position");

CREATE UNIQUE INDEX "JourneyTrackingEvent_dedupeKey_key" ON "forcemultiplier"."JourneyTrackingEvent"("dedupeKey");
CREATE INDEX "JourneyTrackingEvent_deliveryId_kind_classification_idx" ON "forcemultiplier"."JourneyTrackingEvent"("deliveryId", "kind", "classification");
CREATE INDEX "JourneyTrackingEvent_deliveryId_kind_occurredAt_idx" ON "forcemultiplier"."JourneyTrackingEvent"("deliveryId", "kind", "occurredAt");
CREATE INDEX "JourneyTrackingEvent_linkId_classification_idx" ON "forcemultiplier"."JourneyTrackingEvent"("linkId", "classification");

ALTER TABLE "forcemultiplier"."JourneyVersion"
  ADD CONSTRAINT "JourneyVersion_journeyId_fkey" FOREIGN KEY ("journeyId") REFERENCES "forcemultiplier"."Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."JourneyEmail"
  ADD CONSTRAINT "JourneyEmail_journeyId_fkey" FOREIGN KEY ("journeyId") REFERENCES "forcemultiplier"."Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyEmail"
  ADD CONSTRAINT "JourneyEmail_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "forcemultiplier"."JourneyVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyEmail"
  ADD CONSTRAINT "JourneyEmail_footerId_fkey" FOREIGN KEY ("footerId") REFERENCES "forcemultiplier"."EmailFooter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."JourneyEnrollment"
  ADD CONSTRAINT "JourneyEnrollment_journeyId_fkey" FOREIGN KEY ("journeyId") REFERENCES "forcemultiplier"."Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyEnrollment"
  ADD CONSTRAINT "JourneyEnrollment_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "forcemultiplier"."JourneyVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyEnrollment"
  ADD CONSTRAINT "JourneyEnrollment_personId_fkey" FOREIGN KEY ("personId") REFERENCES "forcemultiplier"."Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."JourneyStepLog"
  ADD CONSTRAINT "JourneyStepLog_journeyId_fkey" FOREIGN KEY ("journeyId") REFERENCES "forcemultiplier"."Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyStepLog"
  ADD CONSTRAINT "JourneyStepLog_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "forcemultiplier"."JourneyEnrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."JourneyDelivery"
  ADD CONSTRAINT "JourneyDelivery_journeyId_fkey" FOREIGN KEY ("journeyId") REFERENCES "forcemultiplier"."Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyDelivery"
  ADD CONSTRAINT "JourneyDelivery_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "forcemultiplier"."JourneyVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyDelivery"
  ADD CONSTRAINT "JourneyDelivery_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "forcemultiplier"."JourneyEnrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."JourneyLink"
  ADD CONSTRAINT "JourneyLink_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "forcemultiplier"."JourneyVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."JourneyTrackingEvent"
  ADD CONSTRAINT "JourneyTrackingEvent_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "forcemultiplier"."JourneyDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forcemultiplier"."JourneyTrackingEvent"
  ADD CONSTRAINT "JourneyTrackingEvent_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "forcemultiplier"."JourneyLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;

REVOKE ALL ON TABLE "forcemultiplier"."Journey" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyVersion" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyEmail" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyEnrollment" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyStepLog" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyDelivery" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyLink" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."JourneyTrackingEvent" FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."Journey" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyVersion" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyEmail" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyEnrollment" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyStepLog" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyDelivery" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyLink" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyTrackingEvent" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."Journey" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyVersion" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyEmail" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyEnrollment" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyStepLog" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyDelivery" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyLink" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."JourneyTrackingEvent" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "forcemultiplier"."Journey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyEmail" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyEnrollment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyStepLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."JourneyTrackingEvent" ENABLE ROW LEVEL SECURITY;
