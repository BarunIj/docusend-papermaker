-- Only the new foundation tables acquire foreign keys. Existing workspace IDs are unchanged.
ALTER TABLE "paywall_configs" ADD CONSTRAINT "paywall_configs_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DealRoomSession" ADD CONSTRAINT "DealRoomSession_dealRoomId_fkey" FOREIGN KEY ("dealRoomId") REFERENCES "DealRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DealRoomStageEvent" ADD CONSTRAINT "DealRoomStageEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DealRoomSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeamPlanQuota" ADD CONSTRAINT "TeamPlanQuota_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UsageMeterEvent" ADD CONSTRAINT "UsageMeterEvent_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BillingWebhookReceipt" ADD CONSTRAINT "BillingWebhookReceipt_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgencyPortalConfig" ADD CONSTRAINT "AgencyPortalConfig_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgencyClientWorkspace" ADD CONSTRAINT "AgencyClientWorkspace_agencyTeamId_fkey" FOREIGN KEY ("agencyTeamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DealRoom" ADD CONSTRAINT "DealRoom_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmConnection" ADD CONSTRAINT "CrmConnection_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmWebhookEndpoint" ADD CONSTRAINT "CrmWebhookEndpoint_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmDeliveryAttempt" ADD CONSTRAINT "CrmDeliveryAttempt_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
