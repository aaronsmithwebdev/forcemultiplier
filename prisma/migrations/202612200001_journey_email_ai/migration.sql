ALTER TABLE "forcemultiplier"."AiConversation"
  ADD COLUMN "journeyEmailId" TEXT;

CREATE UNIQUE INDEX "AiConversation_journeyEmailId_key"
  ON "forcemultiplier"."AiConversation"("journeyEmailId");

ALTER TABLE "forcemultiplier"."AiConversation"
  ADD CONSTRAINT "AiConversation_journeyEmailId_fkey"
  FOREIGN KEY ("journeyEmailId")
  REFERENCES "forcemultiplier"."JourneyEmail"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
