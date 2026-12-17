ALTER TABLE "forcemultiplier"."WorkspaceSettings"
  ADD COLUMN "aiChatProvider" TEXT,
  ADD COLUMN "aiImageProvider" TEXT,
  ADD COLUMN "aiDailyLimit" INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN "aiImageDailyLimit" INTEGER NOT NULL DEFAULT 25,
  ADD COLUMN "brandColors" JSONB,
  ADD COLUMN "brandVoice" TEXT;

CREATE TABLE "forcemultiplier"."AiProviderConfig" (
  "provider" TEXT NOT NULL,
  "encryptedApiKey" TEXT NOT NULL,
  "chatModel" TEXT NOT NULL,
  "imageModel" TEXT NOT NULL,
  "checkedAt" TIMESTAMP(3),
  "error" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiProviderConfig_pkey" PRIMARY KEY ("provider")
);

CREATE TABLE "forcemultiplier"."AiConversation" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT,
  "templateId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiConversation_campaignId_key" ON "forcemultiplier"."AiConversation"("campaignId");
CREATE UNIQUE INDEX "AiConversation_templateId_key" ON "forcemultiplier"."AiConversation"("templateId");

ALTER TABLE "forcemultiplier"."AiConversation"
  ADD CONSTRAINT "AiConversation_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "forcemultiplier"."Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "forcemultiplier"."AiConversation"
  ADD CONSTRAINT "AiConversation_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "forcemultiplier"."EmailTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "forcemultiplier"."AiMessage" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdBy" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "generatedImages" JSONB,
  "suggestedMetadata" JSONB,
  "designApplied" BOOLEAN NOT NULL DEFAULT false,
  "designSummary" TEXT,
  "beforeContent" JSONB,
  "afterContent" JSONB,
  "inputTokens" INTEGER NOT NULL DEFAULT 0,
  "outputTokens" INTEGER NOT NULL DEFAULT 0,
  "imageCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiMessage_conversationId_createdAt_idx" ON "forcemultiplier"."AiMessage"("conversationId", "createdAt");
CREATE INDEX "AiMessage_createdAt_idx" ON "forcemultiplier"."AiMessage"("createdAt");

ALTER TABLE "forcemultiplier"."AiMessage"
  ADD CONSTRAINT "AiMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "forcemultiplier"."AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "forcemultiplier"."AiProviderConfig" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."AiConversation" FROM PUBLIC;
REVOKE ALL ON TABLE "forcemultiplier"."AiMessage" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."AiProviderConfig" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."AiConversation" FROM anon;
    REVOKE ALL ON TABLE "forcemultiplier"."AiMessage" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "forcemultiplier"."AiProviderConfig" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."AiConversation" FROM authenticated;
    REVOKE ALL ON TABLE "forcemultiplier"."AiMessage" FROM authenticated;
  END IF;
END $$;
ALTER TABLE "forcemultiplier"."AiProviderConfig" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."AiConversation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "forcemultiplier"."AiMessage" ENABLE ROW LEVEL SECURITY;
