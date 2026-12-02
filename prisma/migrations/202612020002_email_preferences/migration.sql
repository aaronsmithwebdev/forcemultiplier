CREATE TABLE "forcemultiplier"."PreferenceCategory" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "forcemultiplier"."CategoryPreference" (
  "email" TEXT NOT NULL,
  "categoryId" TEXT NOT NULL,
  "optedIn" BOOLEAN NOT NULL,
  "source" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CategoryPreference_pkey" PRIMARY KEY ("email", "categoryId"),
  CONSTRAINT "CategoryPreference_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "forcemultiplier"."PreferenceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "CategoryPreference_categoryId_optedIn_idx" ON "forcemultiplier"."CategoryPreference"("categoryId", "optedIn");

CREATE TABLE "forcemultiplier"."PreferenceEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "email" TEXT NOT NULL,
  "categoryId" TEXT,
  "optedIn" BOOLEAN,
  "source" TEXT NOT NULL,
  "actorId" TEXT,
  "audienceId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PreferenceEvent_email_createdAt_idx" ON "forcemultiplier"."PreferenceEvent"("email", "createdAt");

ALTER TABLE "forcemultiplier"."Campaign" ADD COLUMN "preferenceCategoryId" TEXT, ADD COLUMN "preferenceExclusionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "forcemultiplier"."CampaignSend" ADD COLUMN "preferenceCategoryId" TEXT, ADD COLUMN "preferenceExclusionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['PreferenceCategory','CategoryPreference','PreferenceEvent'] LOOP
    EXECUTE format('ALTER TABLE forcemultiplier.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE forcemultiplier.%I FROM PUBLIC', table_name);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('REVOKE ALL ON TABLE forcemultiplier.%I FROM anon',table_name); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE forcemultiplier.%I FROM authenticated',table_name); END IF;
  END LOOP;
END $$;
