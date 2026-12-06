CREATE TABLE "forcemultiplier"."WorkspaceUser" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "supabaseUserId" TEXT,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL DEFAULT '',
  "role" TEXT NOT NULL DEFAULT 'member',
  "status" TEXT NOT NULL DEFAULT 'invited',
  "invitedBy" TEXT,
  "invitedAt" TIMESTAMP(3),
  "lastSignInAt" TIMESTAMP(3),
  "disabledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE UNIQUE INDEX "WorkspaceUser_supabaseUserId_key" ON "forcemultiplier"."WorkspaceUser"("supabaseUserId");
CREATE UNIQUE INDEX "WorkspaceUser_email_key" ON "forcemultiplier"."WorkspaceUser"("email");
CREATE INDEX "WorkspaceUser_status_role_idx" ON "forcemultiplier"."WorkspaceUser"("status", "role");

DO $$ BEGIN
  ALTER TABLE "forcemultiplier"."WorkspaceUser" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE "forcemultiplier"."WorkspaceUser" FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."WorkspaceUser" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."WorkspaceUser" FROM authenticated;
  END IF;
END $$;
