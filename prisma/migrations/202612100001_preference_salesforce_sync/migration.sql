CREATE TABLE "forcemultiplier"."SalesforcePreferenceSync" (
  "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'salesforce',
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "orgId" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "lastRunAt" TIMESTAMP(3),
  "lastCompletedAt" TIMESTAMP(3),
  "error" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "forcemultiplier"."PreferenceSalesforceMapping" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "categoryId" TEXT NOT NULL UNIQUE,
  "orgId" TEXT NOT NULL,
  "objectName" TEXT NOT NULL,
  "contactField" TEXT,
  "contactRelationship" TEXT,
  "matchField" TEXT,
  "matchValue" TEXT,
  "fieldName" TEXT NOT NULL,
  "fieldType" TEXT NOT NULL,
  "optedInValue" TEXT NOT NULL,
  "optedOutValue" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "cursor" TIMESTAMP(3),
  "scanCursor" TEXT,
  "scanUntil" TIMESTAMP(3),
  "lastScannedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PreferenceSalesforceMapping_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "forcemultiplier"."PreferenceCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PreferenceSalesforceMapping_orgId_objectName_idx" ON "forcemultiplier"."PreferenceSalesforceMapping"("orgId", "objectName");

CREATE TABLE "forcemultiplier"."PreferenceSyncEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "dedupeKey" TEXT NOT NULL UNIQUE,
  "orgId" TEXT NOT NULL,
  "mappingId" TEXT NOT NULL,
  "mappingVersion" INTEGER NOT NULL DEFAULT 1,
  "categoryId" TEXT NOT NULL,
  "email" TEXT,
  "optedIn" BOOLEAN NOT NULL,
  "direction" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "sourceUpdatedAt" TIMESTAMP(3) NOT NULL,
  "salesforceContactId" TEXT,
  "salesforceRecordId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "error" TEXT,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3)
);
CREATE INDEX "PreferenceSyncEvent_orgId_direction_status_availableAt_idx" ON "forcemultiplier"."PreferenceSyncEvent"("orgId", "direction", "status", "availableAt");
CREATE INDEX "PreferenceSyncEvent_orgId_categoryId_email_recordedAt_idx" ON "forcemultiplier"."PreferenceSyncEvent"("orgId", "categoryId", "email", "recordedAt");
CREATE INDEX "PreferenceSyncEvent_orgId_recordedAt_idx" ON "forcemultiplier"."PreferenceSyncEvent"("orgId", "recordedAt");

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['SalesforcePreferenceSync','PreferenceSalesforceMapping','PreferenceSyncEvent'] LOOP
    EXECUTE format('ALTER TABLE forcemultiplier.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE forcemultiplier.%I FROM PUBLIC', table_name);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('REVOKE ALL ON TABLE forcemultiplier.%I FROM anon',table_name); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE forcemultiplier.%I FROM authenticated',table_name); END IF;
  END LOOP;
END $$;
