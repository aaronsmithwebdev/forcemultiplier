ALTER TABLE "forcemultiplier"."WorkspaceSettings" ADD COLUMN "businessName" TEXT, ADD COLUMN "logoUrl" TEXT;

UPDATE "forcemultiplier"."WorkspaceSettings"
SET "businessName" = 'Mito Foundation'
WHERE id = 'workspace' AND "businessName" IS NULL;
