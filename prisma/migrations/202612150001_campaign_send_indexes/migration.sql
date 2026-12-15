-- Index foreign keys referencing Person to avoid full-table scans on Person deletes/merges,
-- and add a composite (sendId, status, email) index for ordered CampaignRecipient batch reads.
CREATE INDEX "AudienceMember_personId_idx" ON "forcemultiplier"."AudienceMember"("personId");
CREATE INDEX "ManualAudienceMember_personId_idx" ON "forcemultiplier"."ManualAudienceMember"("personId");
DROP INDEX IF EXISTS "forcemultiplier"."CampaignRecipient_sendId_status_idx";
CREATE INDEX "CampaignRecipient_sendId_status_email_idx" ON "forcemultiplier"."CampaignRecipient"("sendId", "status", "email");
CREATE INDEX "CampaignRecipient_personId_idx" ON "forcemultiplier"."CampaignRecipient"("personId");
CREATE INDEX "FunraisinParticipant_personId_idx" ON "forcemultiplier"."FunraisinParticipant"("personId");
CREATE INDEX "FunraisinDonation_personId_idx" ON "forcemultiplier"."FunraisinDonation"("personId");
CREATE INDEX "PersonSource_personId_idx" ON "forcemultiplier"."PersonSource"("personId");
