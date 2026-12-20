import {
  audienceImportInput,
  previewAudienceImport,
  commitAudienceImport,
} from "@/lib/audience-imports";
import { personLinkCandidates, confirmPersonLink } from "@/lib/people";
import {
  funraisinAudiencePage,
  funraisinAudienceConnection,
} from "@/lib/funraisin-audiences";
import {
  marketingResubscriptionInput,
  marketingResubscriptionState,
  createMarketingResubscription,
  verifyMarketingResubscription,
  retryMarketingResubscription,
} from "@/lib/marketing-resubscriptions";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { TemplateContent } from "@templatical/types";
import { db } from "@/lib/db";
import {
  applyBulkPreference,
  previewBulkPreference,
  savePreferenceCategory,
  setCategoryPreferences,
  staffPreferences,
  subscriberPreferences,
} from "@/lib/preferences";
import {
  deletePreferenceMapping,
  preferenceSyncObjectFields,
  preferenceSyncObjects,
  preferenceSyncState,
  retrySalesforcePreferenceEvents,
  runSalesforcePreferenceSync,
  savePreferenceMapping,
  setSalesforcePreferenceSync,
} from "@/lib/preference-sync";
import {
  getSalesforceContactCampaigns,
  getSalesforceContactOverview,
  getSalesforceContactPreferences,
  requireSalesforceIntegrationAuth,
  SALESFORCE_CONTACT_ID_RE,
  updateSalesforceContactPreferences,
} from "@/lib/salesforce-integration-api";
import {
  defaultTimeZone,
  scheduledLocalTime,
  timeZones,
} from "@/lib/time-zone";
import {
  runFunraisinSyncStep,
  funraisinSyncState,
  setFunraisinCurrentYearOnly,
} from "@/lib/funraisin";
import {
  contactMirrorState,
  importMirrorFields,
  rebuildContactMirror,
  runContactMirrorStep,
  setContactMirrorEnabled,
  setContactMirrorExclusions,
  setContactMirrorFields,
} from "@/lib/contact-mirror";
import { AppError, publicError } from "@/lib/errors";
import {
  changeOwnPassword,
  completePasswordReset,
  login,
  logout,
  requireSession,
  startSsoLogin,
  updateOwnProfile,
  type WorkspaceSession,
} from "@/lib/auth";
import {
  deleteUser,
  inviteUser,
  listUsers,
  requestPasswordReset,
  resendUserInvite,
  updateUser,
} from "@/lib/users";
import { appUrl, checkOrigin, encrypt, salesforceHost } from "@/lib/security";
import {
  callbackUrl,
  finishOAuth,
  isProvider,
  providerRequest,
  startOAuth,
  testConnection,
  connection,
  sfQuery,
  SF_VERSION,
} from "@/lib/providers";
import {
  catalog,
  describe,
  enrich,
  sourceQuery,
  validatePaths,
  reportPage,
} from "@/lib/salesforce";
import { previewQuery, validateQuery, sfId } from "@/lib/soql";
import {
  addManualMember,
  createAudience,
  pullStep,
  runBackgroundPulls,
  removeManualMember,
  startPull,
  updateAudienceQuery,
  updateAudienceFields,
  updateAudienceExclusions,
} from "@/lib/audiences";
import {
  deliveryStep,
  runBackgroundDeliveries,
  startDelivery,
} from "@/lib/deliveries";
import { mailgunStatus, resolveMailgunSendingDomain } from "@/lib/mailgun";
import { receiveMailgunWebhook } from "@/lib/mailgun-webhooks";
import {
  saveWorkspaceSettings,
  workspaceSettingsState,
} from "@/lib/workspace-settings";
import {
  archivePreview,
  archiveState,
  archiveStep,
  createCampaignFromArchive,
  startArchiveImport,
} from "@/lib/archive";
import { archivePreviewPolicy } from "@/lib/archive-preview";
import {
  imageBackupState,
  imageBackupStep,
  startImageBackup,
} from "@/lib/archive-image-import";
import {
  runScheduleNow,
  runScheduler,
  purgeExpiredDeliveryIssues,
  saveSchedule,
  setScheduleEnabled,
} from "@/lib/schedules";
import {
  retryUnsubscribeEvents,
  runUnsubscribeSync,
  setUnsubscribeSync,
  unsubscribeState,
} from "@/lib/unsubscribes";
import {
  confirmConsentBaseline,
  importSuppressions,
  retrySalesforceSuppressionEvents,
  runSalesforceSuppressionSync,
  setSalesforceSuppressionSync,
  suppressionState,
} from "@/lib/suppressions";
import {
  createResubscribeJob,
  finishResubscribeUpload,
  resubscribeJobInput,
  resubscribeState,
  runResubscriptions,
  setResubscribeStatus,
  uploadResubscribeChunk,
} from "@/lib/resubscriptions";
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  getTemplateVersion,
  listTemplates,
  listTemplateVersions,
  restoreTemplateVersion,
  saveTemplate,
  templateMergeTags,
  templateThumbnailHtml,
} from "@/lib/email-templates";
import {
  createFooter,
  deleteFooter,
  getFooter,
  listFooters,
  updateFooter,
} from "@/lib/email-footers";
import {
  campaignThumbnailHtml,
  createCampaign,
  deleteCampaign,
  getCampaign,
  getCampaignVersion,
  listCampaigns,
  listCampaignVersions,
  restoreCampaignVersion,
  saveCampaign,
} from "@/lib/campaigns";
import {
  renderCampaignHtml,
  sendMailgunTest,
  sendMailgunTestHtml,
} from "@/lib/campaign-email";
import {
  campaignAudienceOptions,
  previewCampaignRecipients,
  campaignSendStep,
  cancelCampaignSend,
  saveAndPreviewCampaignAudience,
  startCampaignSend,
} from "@/lib/campaign-sends";
import {
  exportCampaignResultsCsv,
  getCampaignResultRecipients,
  getCampaignResults,
  type RecipientFilter,
} from "@/lib/campaign-results";
import { APPLE_FEED_ID, refreshAppleIpFeed } from "@/lib/campaign-tracking";
import {
  AI_PROVIDER_CATALOG,
  aiAdminState,
  aiPublicStatus,
  deleteAiProviderConfig,
  getOptionalProviderApiKey,
  getStoredProviderCredentials,
  isAiProvider,
  recordAiProviderCheck,
  saveAiProviderConfig,
  saveAiWorkspaceSettings,
  type AiProvider,
} from "@/lib/ai/config";
import {
  listAiProviderModels,
  testAiProviderConnection,
} from "@/lib/ai/providers";
import {
  clearAiConversation,
  generateStandaloneBanner,
  getAiConversationHistory,
  revertAiMessage,
  type AiScope,
} from "@/lib/ai/chat";
import { runJourneysCronStep } from "@/lib/journeys/engine";
import {
  advanceTestEnrollmentNow,
  applyTemplateToJourneyEmail,
  createJourney,
  deleteJourney,
  ensureDraftVersion,
  enrollManualOrTest,
  exitEnrollmentManually,
  getJourney,
  getJourneyEmail,
  getJourneyEnrollmentDetail,
  getJourneyResults,
  journeyBuilderOptions,
  listJourneyEnrollments,
  listJourneys,
  publishJourney,
  saveJourneyDraft,
  saveJourneyEmail,
  sendJourneyEmailTest,
  setJourneyStatus,
  updateJourneySettings,
  validateVersionEmailsAndGraph,
} from "@/lib/journeys/service";
import {
  REENTRY_POLICIES,
  type JourneyBlueprintId,
} from "@/lib/journeys/schema";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const credentials = z.object({
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase().trim()),
  password: z.string().min(1).max(128),
});
const queryBody = z.object({
  query: z.string().max(20000),
  fields: z.array(z.string().max(200)).max(30).default([]),
});
async function body(request: Request, maxLength = 50000) {
  const text = await request.text();
  if (text.length > maxLength) throw new AppError("Request is too large.", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("Invalid request body.");
  }
}
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
async function handle(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path: p } = await context.params;
  const key = p.join("/");
  const method = request.method;
  const params = request.nextUrl.searchParams;
  try {
    if (key === "webhooks/mailgun" && method === "POST") {
      const payload = await request.text();
      if (payload.length > 200_000)
        throw new AppError("Mailgun webhook is too large.", 413);
      return json(await receiveMailgunWebhook(payload));
    }
    if (key === "cron/archive" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await archiveStep());
    }
    if (key === "cron/resubscriptions" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runResubscriptions());
    }
    if (key === "cron/sync" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runScheduler());
    }
    if (key === "cron/audience-pulls" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runBackgroundPulls());
    }
    if (key === "cron/deliveries" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runBackgroundDeliveries());
    }
    if (key === "cron/cleanup" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      const [deliveryIssues, appleIpFeed] = await Promise.all([
        purgeExpiredDeliveryIssues(),
        (async () => {
          try {
            const existing = await db.trackingIpFeed.findUnique({
              where: { id: APPLE_FEED_ID },
              select: { fetchedAt: true },
            });
            if (
              existing &&
              Date.now() - existing.fetchedAt.getTime() < 24 * 3_600_000
            )
              return { skipped: true };
            return await refreshAppleIpFeed();
          } catch (error) {
            return { error: publicError(error).error };
          }
        })(),
      ]);
      return json({ deliveryIssues, appleIpFeed });
    }
    if (key === "cron/unsubscribes" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runSalesforceSuppressionSync());
    }
    if (key === "cron/preferences" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runSalesforcePreferenceSync());
    }
    if (key === "cron/campaign-sends" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json((await campaignSendStep()) || { idle: true });
    }
    if (key === "cron/contact-mirror" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runContactMirrorStep());
    }
    if (key === "cron/funraisin" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runFunraisinSyncStep());
    }
    if (key === "cron/journeys" && method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (
        !secret ||
        request.headers.get("authorization") !== `Bearer ${secret}`
      )
        throw new AppError("Cron authorization failed.", 401);
      return json(await runJourneysCronStep());
    }
    if (
      p[0] === "integrations" &&
      p[1] === "salesforce" &&
      p[2] === "contacts" &&
      p[3]
    ) {
      await requireSalesforceIntegrationAuth(request);
      const contactId = z
        .string()
        .regex(SALESFORCE_CONTACT_ID_RE, "Invalid Salesforce Contact ID.")
        .parse(p[3]);
      const queryEmail = params.get("email")?.trim().slice(0, 254) || undefined;
      const parseLimit = () =>
        z.coerce
          .number()
          .int()
          .min(1)
          .max(100)
          .default(25)
          .parse(params.get("limit") || "25");
      const parseOffset = () =>
        z.coerce
          .number()
          .int()
          .min(0)
          .max(100_000)
          .default(0)
          .parse(params.get("offset") || "0");
      const includeBots =
        params.get("includeBots") === "1" ||
        params.get("includeBots") === "true";

      if (p.length === 4 && method === "GET")
        return json(
          await getSalesforceContactOverview(contactId, {
            email: queryEmail,
            limit: parseLimit(),
            offset: parseOffset(),
            includeBots,
          }),
        );
      if (p.length === 5 && p[4] === "campaigns" && method === "GET")
        return json(
          await getSalesforceContactCampaigns(contactId, {
            email: queryEmail,
            limit: parseLimit(),
            offset: parseOffset(),
            includeBots,
          }),
        );
      if (p.length === 5 && p[4] === "preferences" && method === "GET")
        return json(
          await getSalesforceContactPreferences(contactId, {
            email: queryEmail,
          }),
        );
      if (p.length === 5 && p[4] === "preferences" && method === "PUT") {
        const data = z
          .object({
            email: z.string().trim().max(254).nullable().optional(),
            actor: z.string().trim().max(120).nullable().optional(),
            choices: z
              .array(
                z.object({
                  categoryId: z.string().min(1).max(100),
                  optedIn: z.boolean(),
                }),
              )
              .min(1)
              .max(100),
          })
          .parse(await body(request));
        return json(await updateSalesforceContactPreferences(contactId, data));
      }
      throw new AppError("Route not found.", 404);
    }
    if (method !== "GET") checkOrigin(request);
    if (key === "auth/login" && method === "POST") {
      const data = credentials.parse(await body(request));
      const signedIn = await login(data.email, data.password);
      return json({
        ok: true,
        role: signedIn.role,
        redirectTo: signedIn.role === "admin" ? "/connections" : "/audiences",
      });
    }
    if (key === "auth/oauth" && method === "POST") {
      const data = z
        .object({ provider: z.enum(["google", "azure"]) })
        .parse(await body(request));
      return json({ url: await startSsoLogin(data.provider) });
    }
    if (key === "auth/forgot-password" && method === "POST") {
      const data = z
        .object({
          email: z
            .email()
            .max(254)
            .transform((v) => v.toLowerCase().trim()),
        })
        .parse(await body(request));
      return json(await requestPasswordReset(data.email));
    }
    const user = await requireSession();
    const ensureAdmin = (actor: WorkspaceSession) => {
      if (actor.role !== "admin")
        throw new AppError("Admin access is required.", 403);
    };
    if (key === "auth/reset-password" && method === "POST") {
      const data = z
        .object({
          password: z.string().min(10).max(128),
          name: z.string().trim().max(120).optional(),
        })
        .parse(await body(request));
      return json(await completePasswordReset(data.password, data.name));
    }
    if (key === "account" && method === "GET") return json(user);
    if (key === "account" && method === "PATCH") {
      const data = z
        .object({ name: z.string().trim().max(120) })
        .parse(await body(request));
      return json(await updateOwnProfile(data.name));
    }
    if (key === "account/password" && method === "POST") {
      const data = z
        .object({
          currentPassword: z.string().min(1).max(128),
          newPassword: z.string().min(10).max(128),
        })
        .parse(await body(request));
      return json(
        await changeOwnPassword(data.currentPassword, data.newPassword),
      );
    }
    if (key === "users" && method === "GET") {
      ensureAdmin(user);
      return json(await listUsers(user));
    }
    if (key === "users/invite" && method === "POST") {
      ensureAdmin(user);
      const data = z
        .object({
          email: z
            .email()
            .max(254)
            .transform((v) => v.toLowerCase().trim()),
          name: z.string().trim().max(120).default(""),
          role: z.enum(["admin", "member"]).default("member"),
        })
        .parse(await body(request));
      return json(await inviteUser({ ...data, actor: user }), 201);
    }
    if (p[0] === "users" && p[1]) {
      ensureAdmin(user);
      const id = z.string().min(1).max(100).parse(p[1]);
      if (p[2] === "resend-invite" && method === "POST")
        return json(await resendUserInvite(id, user));
      if (p.length === 2 && method === "PATCH") {
        const data = z
          .object({
            name: z.string().trim().max(120).optional(),
            role: z.enum(["admin", "member"]).optional(),
            status: z.enum(["active", "disabled"]).optional(),
          })
          .parse(await body(request));
        return json(await updateUser(id, data, user));
      }
      if (p.length === 2 && method === "DELETE")
        return json(await deleteUser(id, user));
    }
    const templateContent = z
      .object({
        blocks: z.array(z.unknown()).max(1000),
        settings: z.record(z.string(), z.unknown()),
      })
      .passthrough();
    const templateName = z.string().trim().min(1).max(120);
    const templateId = z.string().min(1).max(100);
    const campaignContent = templateContent;
    const campaignName = z.string().trim().min(1).max(120);
    const singleLine = (max: number) =>
      z
        .string()
        .trim()
        .min(1)
        .max(max)
        .regex(/^[^\r\n]+$/);
    const senderName = singleLine(100).regex(/^[^<>]+$/);
    const email = z
      .email()
      .max(254)
      .transform((value) => value.toLowerCase());
    const ruleFilter = z.object({
      field: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
        .max(100),
      type: z
        .string()
        .regex(/^[a-z]+$/)
        .max(30),
      operator: z.enum([
        "eq",
        "neq",
        "gt",
        "gte",
        "lt",
        "lte",
        "contains",
        "starts",
        "includes",
        "excludes",
        "is_null",
        "not_null",
      ]),
      value: z.string().max(1000),
      conjunction: z.enum(["AND", "OR"]),
    });
    const exclusionGroup: z.ZodType<any> = z.lazy(() =>
      z.object({
        conjunction: z.enum(["AND", "OR"]),
        items: z.array(z.union([ruleFilter, exclusionGroup])).max(20),
      }),
    );
    const audienceSelection = z.object({
      audienceIds: z.array(templateId).min(1).max(100),
      exclusionAudienceIds: z.array(templateId).max(100).default([]),
      manualExclusions: z.array(email).max(5000).default([]),
      exclusionRules: exclusionGroup,
      preferenceCategoryId: z.union([templateId, z.literal("")]).nullable(),
      preferenceExclusionIds: z.array(templateId).max(100).default([]),
    });
    const preferenceChoice = z.object({
      categoryId: templateId,
      optedIn: z.boolean(),
    });
    const categoryInput = z.object({
      title: singleLine(120),
      description: singleLine(300),
      imageUrl: z
        .url({ protocol: /^https$/ })
        .max(2048)
        .nullable()
        .optional(),
    });
    if (key === "preferences" && method === "GET")
      return json(await staffPreferences(params.get("q") || ""));
    if (key === "preferences/categories" && method === "POST") {
      const data = categoryInput.parse(await body(request));
      return json(
        await savePreferenceCategory(
          null,
          data.title,
          data.description,
          data.imageUrl,
        ),
        201,
      );
    }
    if (
      p[0] === "preferences" &&
      p[1] === "categories" &&
      p[2] &&
      p.length === 3 &&
      method === "PATCH"
    ) {
      const data = categoryInput.parse(await body(request));
      return json(
        await savePreferenceCategory(
          templateId.parse(p[2]),
          data.title,
          data.description,
          data.imageUrl,
        ),
      );
    }
    if (key === "preferences/contact" && method === "GET") {
      const selected = email.parse(params.get("email"));
      const contact = await db.person.findFirst({
        where: { email: selected, mergedIntoId: null },
        select: { id: true },
      });
      if (!contact) throw new AppError("Contact not found.", 404);
      return json(await subscriberPreferences(selected));
    }
    if (key === "preferences/contact" && method === "PUT") {
      const data = z
        .union([
          z.object({ email, choices: z.array(preferenceChoice).min(1) }),
          preferenceChoice.extend({ email }),
        ])
        .parse(await body(request));
      const contact = await db.person.findFirst({
        where: { email: data.email, mergedIntoId: null },
        select: { id: true },
      });
      if (!contact) throw new AppError("Contact not found.", 404);
      return json(
        await setCategoryPreferences(
          data.email,
          "choices" in data ? data.choices : [data],
          "staff",
          user.id,
        ),
      );
    }
    if (key === "preferences/bulk/preview" && method === "POST") {
      const data = preferenceChoice
        .extend({ audienceId: templateId })
        .parse(await body(request));
      return json(
        await previewBulkPreference(
          data.audienceId,
          data.categoryId,
          data.optedIn,
        ),
      );
    }
    if (key === "preferences/bulk" && method === "POST") {
      const data = preferenceChoice
        .extend({ audienceId: templateId, runId: templateId })
        .parse(await body(request));
      return json(
        await applyBulkPreference(
          data.audienceId,
          data.categoryId,
          data.optedIn,
          data.runId,
          user.id,
        ),
      );
    }
    if (key === "preferences/salesforce" && method === "GET")
      return json(await preferenceSyncState());
    if (key === "preferences/salesforce/objects" && method === "GET")
      return json(await preferenceSyncObjects());
    if (key === "preferences/salesforce/fields" && method === "GET") {
      const objectName = z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
        .max(120)
        .parse(params.get("object") ?? "Contact");
      return json(await preferenceSyncObjectFields(objectName));
    }
    if (key === "preferences/salesforce/sync" && method === "PUT") {
      const data = z
        .object({ enabled: z.boolean() })
        .parse(await body(request));
      return json(await setSalesforcePreferenceSync(data.enabled));
    }
    if (key === "preferences/salesforce/sync/run" && method === "POST")
      return json(await runSalesforcePreferenceSync());
    if (key === "preferences/salesforce/sync/retry" && method === "POST")
      return json(await retrySalesforcePreferenceEvents());
    if (
      p[0] === "preferences" &&
      p[1] === "salesforce" &&
      p[2] === "mappings" &&
      p[3] &&
      p.length === 4
    ) {
      const categoryId = templateId.parse(p[3]);
      if (method === "PUT") {
        const sfName = z
          .string()
          .trim()
          .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
          .max(120);
        const data = z
          .object({
            objectName: sfName,
            contactField: sfName.nullable().optional(),
            matchField: sfName.nullable().optional(),
            matchValue: z.string().trim().max(255).nullable().optional(),
            fieldName: sfName,
            optedInValue: z.string().trim().min(1).max(255),
            optedOutValue: z.string().trim().min(1).max(255),
          })
          .parse(await body(request));
        return json(await savePreferenceMapping(categoryId, data));
      }
      if (method === "DELETE")
        return json(await deletePreferenceMapping(categoryId));
    }
    if (key === "audience-imports" && method === "POST") {
      return json(
        await previewAudienceImport(
          audienceImportInput.parse(await body(request, 2_100_000)),
          user.id,
        ),
        201,
      );
    }
    if (
      p[0] === "audience-imports" &&
      p[1] &&
      p[2] === "commit" &&
      p.length === 3 &&
      method === "POST"
    ) {
      const data = z
        .object({
          permissionConfirmed: z.literal(true),
          audienceId: z.string().min(1).max(100).optional(),
          resolutions: z.record(z.string(), z.string().max(100)).default({}),
        })
        .parse(await body(request, 300_000));
      return json(
        await commitAudienceImport(
          p[1],
          data.resolutions,
          user.id,
          data.audienceId,
        ),
      );
    }
    if (
      p[0] === "contacts" &&
      p[1] &&
      p[2] === "salesforce-link" &&
      p.length === 3
    ) {
      if (method === "GET") return json(await personLinkCandidates(p[1]));
      if (method === "POST") {
        const data = z
          .object({
            salesforceId: z
              .string()
              .regex(/^003[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/),
            confirmed: z.literal(true),
          })
          .parse(await body(request));
        return json(await confirmPersonLink(p[1], data.salesforceId, user.id));
      }
    }
    if (key === "footers" && method === "GET")
      return json(await listFooters(params.get("q") || ""));
    if (key === "footers" && method === "POST") {
      const data = z
        .object({
          name: templateName,
          content: templateContent.optional(),
          isDefault: z.boolean().optional(),
        })
        .parse(await body(request, 2_000_000));
      return json(await createFooter(data, user.id), 201);
    }
    if (p[0] === "footers" && p[1] && p.length === 2) {
      const id = templateId.parse(p[1]);
      if (method === "GET") return json(await getFooter(id));
      if (method === "PATCH") {
        const data = z
          .object({
            name: templateName.optional(),
            content: templateContent.optional(),
            isDefault: z.boolean().optional(),
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: "Include a footer field to save.",
          })
          .parse(await body(request, 2_000_000));
        return json(await updateFooter(id, data));
      }
      if (method === "DELETE") return json(await deleteFooter(id));
    }
    if (key === "campaigns" && method === "GET")
      return json(await listCampaigns(params.get("q") || ""));
    if (key === "campaigns" && method === "POST") {
      const data = z
        .object({
          name: campaignName,
          templateId: templateId.optional(),
        })
        .parse(await body(request));
      return json(
        await createCampaign(data.name, user.id, data.templateId),
        201,
      );
    }
    if (p[0] === "campaigns" && p[1]) {
      const id = templateId.parse(p[1]);
      if (p[2] === "thumbnail" && p.length === 3 && method === "GET") {
        // ponytail: Lazy rendering avoids stored files; cache previews if campaign lists grow large.
        return new NextResponse(await campaignThumbnailHtml(id), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "private, no-store",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; font-src https: data:; form-action 'none'; base-uri 'none'",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (p[2] === "design-preview" && p.length === 3 && method === "POST") {
        const data = z
          .object({ content: campaignContent })
          .parse(await body(request, 2_000_000));
        const campaign = await getCampaign(id);
        return json({
          html: await renderCampaignHtml(
            data.content as unknown as TemplateContent,
            (campaign.footer?.content ??
              null) as unknown as TemplateContent | null,
          ),
        });
      }
      if (p[2] === "results" && p.length === 3 && method === "GET")
        return json(await getCampaignResults(id));
      if (
        p[2] === "results" &&
        p[3] === "recipients" &&
        p.length === 4 &&
        method === "GET"
      ) {
        const filter = z
          .enum([
            "all",
            "opened",
            "clicked",
            "apple_mpp",
            "not_opened",
            "bounced",
            "complained",
            "unsubscribed",
            "bot_clicked",
          ])
          .default("all")
          .parse(params.get("filter") || "all") as RecipientFilter;
        const page = z.coerce
          .number()
          .int()
          .min(1)
          .max(10_000)
          .default(1)
          .parse(params.get("page") || "1");
        const pageSize = z.coerce
          .number()
          .int()
          .min(1)
          .max(100)
          .default(50)
          .parse(params.get("pageSize") || "50");
        const linkId = params.get("linkId")
          ? templateId.parse(params.get("linkId"))
          : undefined;
        const includeBots = params.get("includeBots") === "1";
        return json(
          await getCampaignResultRecipients(id, {
            filter,
            linkId,
            includeBots,
            search: params.get("q") || "",
            page,
            pageSize,
          }),
        );
      }
      if (
        p[2] === "results" &&
        p[3] === "export" &&
        p.length === 4 &&
        method === "GET"
      ) {
        const filter = z
          .enum([
            "all",
            "opened",
            "clicked",
            "apple_mpp",
            "not_opened",
            "bounced",
            "complained",
            "unsubscribed",
            "bot_clicked",
          ])
          .default("all")
          .parse(params.get("filter") || "all") as RecipientFilter;
        const linkId = params.get("linkId")
          ? templateId.parse(params.get("linkId"))
          : undefined;
        const includeBots = params.get("includeBots") === "1";
        const exported = await exportCampaignResultsCsv(id, {
          filter,
          linkId,
          includeBots,
          search: params.get("q") || "",
        });
        return new NextResponse(exported.csv, {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${exported.filename}"`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (
        p[2] === "results" &&
        p[3] === "refresh-apple-ips" &&
        p.length === 4 &&
        method === "POST"
      ) {
        return json(await refreshAppleIpFeed());
      }
      if (p[2] === "review" && p.length === 3 && method === "GET")
        return json(await campaignAudienceOptions(id));
      if (p[2] === "recipients" && p.length === 3 && method === "POST") {
        const data = audienceSelection
          .extend({ audienceIds: z.array(templateId).max(100) })
          .parse(await body(request, 1_500_000));
        return json(await saveAndPreviewCampaignAudience(id, data));
      }
      if (p[2] === "send" && p.length === 3 && method === "POST") {
        const data = audienceSelection
          .extend({
            sendAt: z.string().optional(),
            refreshBeforeSend: z.boolean().optional(),
          })
          .parse(await body(request, 1_500_000));
        let scheduledAt: Date | null = null;
        if (data.sendAt !== undefined) {
          const settings = await db.workspaceSettings.findUnique({
            where: { id: "workspace" },
            select: { timeZone: true },
          });
          try {
            scheduledAt = scheduledLocalTime(
              data.sendAt,
              settings?.timeZone ?? defaultTimeZone,
            );
          } catch (error) {
            throw new AppError((error as Error).message, 409);
          }
        }
        await saveAndPreviewCampaignAudience(id, data);
        return json(
          await startCampaignSend(
            id,
            user.id,
            scheduledAt,
            data.refreshBeforeSend,
          ),
          201,
        );
      }
      if (
        p[2] === "send" &&
        p[3] === "cancel" &&
        p.length === 4 &&
        method === "POST"
      )
        return json(await cancelCampaignSend(id));
      if (
        p[2] === "send" &&
        p[3] === "step" &&
        p.length === 4 &&
        method === "POST"
      ) {
        const review = await campaignAudienceOptions(id);
        if (!review.send)
          throw new AppError("This campaign has not been sent.", 404);
        return json(await campaignSendStep(review.send.id));
      }
      if (
        p[2] === "personalisation-preview" &&
        p.length === 3 &&
        method === "POST"
      ) {
        const data = audienceSelection
          .extend({
            search: z.string().max(200).optional(),
            emails: z.array(email).min(1).max(2).optional(),
            content: campaignContent.optional(),
          })
          .parse(await body(request, 2_000_000));
        return json(
          await previewCampaignRecipients(id, data, {
            search: data.search,
            emails: data.emails,
            content: data.content as unknown as TemplateContent | undefined,
          }),
        );
      }
      if (p[2] === "test" && p.length === 3 && method === "POST") {
        const data = z
          .object({
            recipient: email,
            content: campaignContent,
            sample: audienceSelection.extend({ email }).optional(),
          })
          .parse(await body(request, 2_000_000));
        if (!user.email || data.recipient !== user.email.toLowerCase())
          throw new AppError(
            "Test emails can only be sent to your signed-in address.",
            403,
          );
        const campaign = await getCampaign(id);
        if (
          !campaign.subject ||
          !campaign.fromName ||
          !campaign.fromEmail ||
          !campaign.replyToEmail
        )
          throw new AppError(
            "Complete and save Send settings before sending a test.",
          );
        const mailgun = await mailgunStatus();
        const sendingDomain = resolveMailgunSendingDomain(
          campaign.fromEmail,
          "service",
          mailgun.domains,
        );
        if (!sendingDomain)
          throw new AppError(
            "The From email must align with a verified Mailgun sending domain.",
            409,
          );
        const settings = {
          ...campaign,
          footerContent: (campaign.footer?.content ??
            null) as unknown as TemplateContent | null,
        };
        const content = data.content as unknown as TemplateContent;
        if (data.sample) {
          const [sample] = await previewCampaignRecipients(id, data.sample, {
            emails: [data.sample.email],
            content,
          });
          return json(
            await sendMailgunTestHtml(
              settings,
              data.recipient,
              sample!.html!,
              undefined,
              undefined,
              sendingDomain,
            ),
            201,
          );
        }
        return json(
          await sendMailgunTest(
            settings,
            data.recipient,
            content,
            undefined,
            undefined,
            sendingDomain,
          ),
          201,
        );
      }
      if (p[2] === "versions" && p.length === 3 && method === "GET")
        return json(await listCampaignVersions(id));
      if (p[2] === "versions" && p[3] && p.length === 4 && method === "GET")
        return json(await getCampaignVersion(id, templateId.parse(p[3])));
      if (
        p[2] === "versions" &&
        p[3] &&
        p[4] === "restore" &&
        method === "POST"
      )
        return json(
          await restoreCampaignVersion(id, templateId.parse(p[3]), user.id),
        );
      if (p.length === 2 && method === "GET")
        return json(await getCampaign(id));
      if (p.length === 2 && method === "PATCH") {
        const data = z
          .object({
            name: campaignName.optional(),
            content: campaignContent.optional(),
            subject: singleLine(500).optional(),
            preheader: z
              .string()
              .trim()
              .max(200)
              .regex(/^[^\r\n]*$/)
              .optional(),
            fromName: senderName.optional(),
            fromEmail: email.optional(),
            replyToEmail: email.optional(),
            serviceNotice: z.boolean().optional(),
            footerId: templateId.nullable().optional(),
          })
          .refine((value) => Object.keys(value).length > 0, {
            message: "Include a campaign field to save.",
          })
          .parse(await body(request, 2_000_000));
        return json(
          await saveCampaign(
            id,
            {
              ...data,
              content: data.content as unknown as TemplateContent | undefined,
            },
            user.id,
          ),
        );
      }
      if (p.length === 2 && method === "DELETE")
        return json(await deleteCampaign(id));
    }
    if (key === "templates/merge-tags" && method === "GET")
      return json(await templateMergeTags());
    if (key === "templates" && method === "GET")
      return json(await listTemplates(params.get("q") || ""));
    if (key === "templates" && method === "POST") {
      const data = z
        .object({ name: templateName, content: templateContent.optional() })
        .parse(await body(request, 2_000_000));
      return json(await createTemplate(data, user.id), 201);
    }
    if (p[0] === "templates" && p[1]) {
      const id = templateId.parse(p[1]);
      if (p[2] === "thumbnail" && p.length === 3 && method === "GET") {
        // ponytail: Lazy rendering avoids stored files; cache previews if template lists grow large.
        return new NextResponse(await templateThumbnailHtml(id), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "private, no-store",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; font-src https: data:; form-action 'none'; base-uri 'none'",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (p[2] === "versions" && p.length === 3 && method === "GET")
        return json(await listTemplateVersions(id));
      if (p[2] === "versions" && p[3] && p.length === 4 && method === "GET")
        return json(await getTemplateVersion(id, templateId.parse(p[3])));
      if (
        p[2] === "versions" &&
        p[3] &&
        p[4] === "restore" &&
        method === "POST"
      )
        return json(
          await restoreTemplateVersion(id, templateId.parse(p[3]), user.id),
        );
      if (p.length === 2 && method === "GET")
        return json(await getTemplate(id));
      if (p.length === 2 && method === "PATCH") {
        const data = z
          .object({
            name: templateName.optional(),
            content: templateContent.optional(),
          })
          .refine((value) => value.name || value.content, {
            message: "Include a template name or content.",
          })
          .parse(await body(request, 2_000_000));
        return json(await saveTemplate(id, data, user.id));
      }
      if (p.length === 2 && method === "DELETE")
        return json(await deleteTemplate(id));
    }
    if (key === "archive" && method === "GET")
      return json(
        await archiveState(
          params.get("q") || "",
          Math.max(
            0,
            Math.min(100000, Math.floor(Number(params.get("offset")) || 0)),
          ),
        ),
      );
    if (key === "archive/start" && method === "POST")
      return json(await startArchiveImport());
    if (key === "archive/step" && method === "POST")
      return json(await archiveStep());
    if (key === "archive/images" && method === "GET")
      return json(await imageBackupState());
    if (key === "archive/images/start" && method === "POST")
      return json(await startImageBackup());
    if (key === "archive/images/step" && method === "POST")
      return json(await imageBackupStep());
    if (
      p[0] === "archive" &&
      p[1] &&
      p[2] === "campaign" &&
      p.length === 3 &&
      method === "POST"
    )
      return json(
        await createCampaignFromArchive(templateId.parse(p[1]), user.id),
        201,
      );
    if (p[0] === "archive" && p[1] && p[2] === "preview" && method === "GET") {
      const preview = await archivePreview(z.string().max(100).parse(p[1]));
      return new NextResponse(preview.html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "Content-Security-Policy": `sandbox; ${archivePreviewPolicy()}`,
          "X-Archive-Images-Unresolved": String(preview.unresolved),
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (key === "mailgun/status" && method === "GET")
      return json(await mailgunStatus());
    if (key === "ai/status" && method === "GET") {
      return json(await aiPublicStatus());
    }
    if (key === "ai/config" && method === "GET") {
      ensureAdmin(user);
      return json(await aiAdminState());
    }
    if (
      p[0] === "ai" &&
      p[1] === "config" &&
      p[2] === "providers" &&
      isAiProvider(p[3])
    ) {
      ensureAdmin(user);
      const provider: AiProvider = p[3];
      if (!p[4] && method === "PUT") {
        const data = z
          .object({
            apiKey: z.string().trim().max(512).optional(),
            chatModel: z.string().trim().min(1).max(160),
            imageModel: z.string().trim().min(1).max(160),
          })
          .parse(await body(request));
        return json(
          await saveAiProviderConfig({
            provider,
            apiKey: data.apiKey,
            chatModel: data.chatModel,
            imageModel: data.imageModel,
          }),
        );
      }
      if (!p[4] && method === "DELETE") {
        return json(await deleteAiProviderConfig(provider));
      }
      if (p[4] === "models" && !p[5] && method === "GET") {
        const apiKey = await getOptionalProviderApiKey(provider);
        const live = await listAiProviderModels(provider, apiKey);
        const catalog = AI_PROVIDER_CATALOG[provider];
        return json({
          chatModels: live.chatModels.length
            ? live.chatModels
            : [...catalog.chatModels],
          imageModels: live.imageModels.length
            ? live.imageModels
            : [...catalog.imageModels],
          source:
            live.chatModels.length || live.imageModels.length
              ? live.source
              : "fallback",
        });
      }
      if (p[4] === "test" && !p[5] && method === "POST") {
        const creds = await getStoredProviderCredentials(provider);
        try {
          const result = await testAiProviderConnection({
            provider: creds.provider,
            apiKey: creds.apiKey,
            model: creds.chatModel,
          });
          await recordAiProviderCheck(provider, null);
          return json({
            ok: true,
            reply: result.reply,
            state: await aiAdminState(),
          });
        } catch (cause) {
          const safe = publicError(cause);
          await recordAiProviderCheck(provider, safe.error);
          throw cause;
        }
      }
    }
    if (key === "ai/config/settings" && method === "PUT") {
      ensureAdmin(user);
      const hexColor = z
        .string()
        .trim()
        .regex(/^#[0-9a-f]{6}$/i)
        .optional()
        .or(z.literal(""));
      const paletteSchema = z.object({
        id: z.string().trim().max(64).optional(),
        name: z.string().trim().min(1).max(80),
        primary: hexColor,
        accent: hexColor,
        background: hexColor,
        surface: hexColor,
        text: hexColor,
        notes: z.string().trim().max(400).optional(),
      });
      const data = z
        .object({
          chatProvider: z
            .enum(["openrouter", "openai", "gemini"])
            .nullable()
            .optional(),
          imageProvider: z
            .enum(["openrouter", "openai", "gemini"])
            .nullable()
            .optional(),
          dailyLimit: z.number().int().min(0).max(5000),
          imageDailyLimit: z.number().int().min(0).max(1000),
          brandPalettes: z.array(paletteSchema).max(12).optional(),
          brandColors: z
            .object({
              primary: hexColor,
              accent: hexColor,
              background: hexColor,
              surface: hexColor,
              text: hexColor,
            })
            .optional(),
          brandVoice: z.string().max(2000).optional(),
        })
        .parse(await body(request));
      return json(
        await saveAiWorkspaceSettings({
          chatProvider: data.chatProvider ?? null,
          imageProvider: data.imageProvider ?? null,
          dailyLimit: data.dailyLimit,
          imageDailyLimit: data.imageDailyLimit,
          brandPalettes: data.brandPalettes?.map((palette, index) => ({
            ...palette,
            id: palette.id || `palette-${index + 1}`,
          })),
          brandColors: data.brandColors,
          brandVoice: data.brandVoice ?? "",
        }),
      );
    }
    if (key === "ai/conversations") {
      const campaignId = params.get("campaignId")?.trim() || "";
      const templateId = params.get("templateId")?.trim() || "";
      const journeyEmailId = params.get("journeyEmailId")?.trim() || "";
      if (
        [campaignId, templateId, journeyEmailId].filter(Boolean).length !== 1
      ) {
        throw new AppError(
          "Provide exactly one of campaignId, templateId, or journeyEmailId.",
          400,
        );
      }
      const scope: AiScope = campaignId
        ? { kind: "campaign", id: campaignId }
        : journeyEmailId
          ? { kind: "journey_email", id: journeyEmailId }
          : { kind: "template", id: templateId };
      if (method === "GET") {
        return json({ messages: await getAiConversationHistory(scope) });
      }
      if (method === "DELETE") {
        return json(await clearAiConversation(scope));
      }
    }
    if (
      p[0] === "ai" &&
      p[1] === "messages" &&
      p[2] &&
      p[3] === "revert" &&
      !p[4] &&
      method === "POST"
    ) {
      return json(await revertAiMessage(p[2], user.id));
    }
    if (key === "ai/banners" && method === "POST") {
      const data = z
        .object({
          campaignId: z.string().min(1).max(64).optional(),
          templateId: z.string().min(1).max(64).optional(),
          journeyEmailId: z.string().min(1).max(64).optional(),
          prompt: z.string().trim().min(3).max(4000),
          alt: z.string().trim().max(240).optional(),
          aspectRatio: z.enum(["16:9", "21:9", "4:3", "1:1"]).default("16:9"),
          referenceImageUrl: z
            .url({ protocol: /^https$/ })
            .max(2048)
            .optional(),
          referenceImageUrls: z
            .array(z.url({ protocol: /^https$/ }).max(2048))
            .max(4)
            .optional(),
          paletteId: z.string().trim().max(64).optional(),
        })
        .refine(
          (v) =>
            [v.campaignId, v.templateId, v.journeyEmailId].filter(Boolean)
              .length === 1,
          {
            message:
              "Provide exactly one of campaignId, templateId, or journeyEmailId.",
          },
        )
        .parse(await body(request));
      const scope: AiScope = data.campaignId
        ? { kind: "campaign", id: data.campaignId }
        : data.journeyEmailId
          ? { kind: "journey_email", id: data.journeyEmailId }
          : { kind: "template", id: data.templateId! };
      return json(
        await generateStandaloneBanner({
          scope,
          userId: user.id,
          prompt: data.prompt,
          alt: data.alt,
          aspectRatio: data.aspectRatio,
          referenceImageUrl: data.referenceImageUrl,
          referenceImageUrls: data.referenceImageUrls,
          paletteId: data.paletteId,
        }),
      );
    }
    if (key === "settings" && method === "GET") {
      ensureAdmin(user);
      return json(await workspaceSettingsState());
    }
    if (key === "settings" && method === "PUT") {
      ensureAdmin(user);
      const data = z
        .object({
          businessName: singleLine(120).nullable().optional(),
          logoUrl: z
            .url({ protocol: /^https$/ })
            .max(2048)
            .nullable()
            .optional(),
          audienceFreshnessDays: z.number().int().min(1).max(365),
          timeZone: z.enum(timeZones),
        })
        .parse(await body(request));
      return json(
        await saveWorkspaceSettings(
          data.timeZone,
          data.audienceFreshnessDays,
          data.businessName,
          data.logoUrl,
        ),
      );
    }
    if (key === "suppressions" && method === "GET")
      return json(await suppressionState(params.get("q") || ""));
    if (key === "suppressions/baseline" && method === "PUT") {
      const data = z
        .object({ confirmed: z.boolean() })
        .parse(await body(request));
      return json(await confirmConsentBaseline(data.confirmed, user.id));
    }
    if (key === "suppressions/import" && method === "POST") {
      const data = z
        .object({
          sourceRef: z.string().trim().min(1).max(120),
          emails: z.array(email).min(1).max(500),
        })
        .parse(await body(request, 150000));
      return json(
        await importSuppressions(data.emails, data.sourceRef, user.id),
      );
    }
    if (key === "suppressions/salesforce-sync" && method === "PUT") {
      const data = z
        .object({ enabled: z.boolean() })
        .parse(await body(request));
      return json(await setSalesforceSuppressionSync(data.enabled));
    }
    if (key === "suppressions/salesforce-sync/run" && method === "POST")
      return json(await runSalesforceSuppressionSync());
    if (key === "suppressions/salesforce-sync/retry" && method === "POST")
      return json(await retrySalesforceSuppressionEvents());
    if (key === "marketing-resubscriptions" && method === "GET")
      return json(await marketingResubscriptionState());
    if (key === "marketing-resubscriptions" && method === "POST")
      return json(
        await createMarketingResubscription(
          marketingResubscriptionInput.parse(await body(request)),
          user.id,
        ),
      );
    if (
      p[0] === "marketing-resubscriptions" &&
      p[1] &&
      p[2] === "verify" &&
      method === "POST"
    )
      return json(await verifyMarketingResubscription(z.uuid().parse(p[1])));
    if (
      p[0] === "marketing-resubscriptions" &&
      p[1] &&
      p[2] === "retry" &&
      method === "POST"
    )
      return json(await retryMarketingResubscription(z.uuid().parse(p[1])));
    if (key === "resubscriptions" && method === "GET")
      return json(await resubscribeState());
    if (key === "resubscriptions" && method === "POST")
      return json(
        await createResubscribeJob(
          resubscribeJobInput.parse(await body(request)),
        ),
        201,
      );
    if (p[0] === "resubscriptions" && p[1]) {
      const id = z.string().max(100).parse(p[1]);
      if (p.length === 2 && method === "GET")
        return json(
          await resubscribeState(
            id,
            params.get("status")?.slice(0, 30) || undefined,
            Math.max(
              0,
              Math.min(100000, Math.floor(Number(params.get("offset")) || 0)),
            ),
          ),
        );
      if (p[2] === "chunk" && method === "POST") {
        const data = z
          .object({
            index: z.number().int().min(0).max(100000),
            emails: z.array(z.string().max(254)).min(1).max(500),
          })
          .parse(await body(request));
        return json(await uploadResubscribeChunk(id, data.index, data.emails));
      }
      if (p[2] === "finish" && method === "POST")
        return json(await finishResubscribeUpload(id));
      if (p[2] === "status" && method === "POST") {
        const data = z
          .object({ action: z.enum(["start", "pause", "cancel"]) })
          .parse(await body(request));
        return json(await setResubscribeStatus(id, data.action));
      }
    }
    if (key === "auth/logout" && method === "POST") {
      await logout();
      return json({ ok: true });
    }
    if (p[0] === "oauth" && isProvider(p[1])) {
      ensureAdmin(user);
      const provider = p[1];
      if (p[2] === "start" && method === "POST")
        return json({ url: await startOAuth(provider, user.id) });
      if (p[2] === "callback" && method === "GET") {
        if (params.has("error"))
          throw new AppError(
            "Authorization was declined or failed. Start again from Connections.",
          );
        const code = params.get("code"),
          state = params.get("state");
        if (!code || !state)
          throw new AppError("Missing OAuth code or state. Start again.");
        await finishOAuth(provider, user.id, state, code);
        return NextResponse.redirect(
          `${appUrl()}/connections?connected=${provider}`,
        );
      }
    }
    if (key === "connections" && method === "GET") {
      const [rows, writeback] = await Promise.all([
        db.connection.findMany(),
        unsubscribeState(),
      ]);
      return json(
        ["salesforce", "constant-contact"].map((provider) => {
          const row = rows.find((r) => r.provider === provider);
          return {
            provider,
            clientId: row?.clientId ?? "",
            hasSecret: !!row?.secret,
            loginUrl: row?.loginUrl ?? "https://login.salesforce.com",
            connected: !!row?.tokens,
            label: row?.label,
            externalId: row?.externalId,
            instanceUrl: row?.instanceUrl,
            checkedAt: row?.checkedAt,
            error: row?.error,
            callbackUrl: callbackUrl(
              provider as "salesforce" | "constant-contact",
            ),
            ...(provider === "salesforce" ? { writeback } : {}),
          };
        }),
      );
    }
    if (key === "contact-mirror" && method === "GET")
      return json(await contactMirrorState());
    if (key === "contact-mirror" && method === "PUT") {
      ensureAdmin(user);
      const { enabled } = z
        .object({ enabled: z.boolean() })
        .parse(await body(request));
      return json(await setContactMirrorEnabled(enabled, user.id));
    }
    if (key === "contact-mirror/fields" && method === "PUT") {
      ensureAdmin(user);
      const { fields } = z
        .object({ fields: z.array(z.string().max(100)).max(30) })
        .parse(await body(request));
      return json(await setContactMirrorFields(fields));
    }
    if (key === "contact-mirror/field-import" && method === "POST") {
      ensureAdmin(user);
      const { id, rows, acceptMissing } = z
        .object({
          id: z.string().uuid(),
          rows: z
            .array(z.array(z.string().max(4096)).min(2).max(31))
            .min(1)
            .max(2000)
            .optional(),
          acceptMissing: z.number().int().positive().optional(),
        })
        .parse(await body(request, 700000));
      return json(await importMirrorFields(id, rows, acceptMissing));
    }
    if (key === "contact-mirror/exclusions" && method === "PUT") {
      ensureAdmin(user);
      const { rules } = z
        .object({ rules: z.unknown() })
        .parse(await body(request));
      return json(await setContactMirrorExclusions(rules));
    }
    if (key === "contact-mirror/rebuild" && method === "POST") {
      ensureAdmin(user);
      return json(await rebuildContactMirror());
    }
    if (key === "contact-mirror/step" && method === "POST") {
      ensureAdmin(user);
      return json(await runContactMirrorStep());
    }
    if (key === "unsubscribe-sync" && method === "PUT") {
      ensureAdmin(user);
      const data = z
        .object({
          enabled: z.boolean(),
          includeExisting: z.boolean().default(false),
        })
        .parse(await body(request));
      return json(await setUnsubscribeSync(data.enabled, data.includeExisting));
    }
    if (key === "unsubscribe-sync/run" && method === "POST") {
      ensureAdmin(user);
      return json(await runUnsubscribeSync());
    }
    if (key === "unsubscribe-sync/retry" && method === "POST") {
      ensureAdmin(user);
      return json(await retryUnsubscribeEvents());
    }
    if (p[0] === "connections" && isProvider(p[1])) {
      ensureAdmin(user);
      const provider = p[1];
      if (method === "PUT") {
        const data = z
          .object({
            clientId: z.string().trim().min(3).max(1000),
            clientSecret: z.string().max(2000).optional(),
            loginUrl: z.string().optional(),
          })
          .parse(await body(request));
        const previous = await db.connection.findUnique({
          where: { provider },
        });
        if (previous?.tokens)
          throw new AppError(
            "Disconnect this account before changing its application credentials.",
            409,
          );
        const secret = data.clientSecret
          ? encrypt(data.clientSecret)
          : previous?.secret;
        if (!secret)
          throw new AppError("Enter your application client secret.");
        const loginUrl =
          provider === "salesforce"
            ? salesforceHost(
                data.loginUrl ?? "https://login.salesforce.com",
                true,
              )
            : "https://authz.constantcontact.com";
        if (previous) {
          const updated = await db.connection.updateMany({
            where: { provider, version: previous.version, tokens: null },
            data: {
              clientId: data.clientId,
              secret,
              loginUrl,
              version: { increment: 1 },
              error: null,
            },
          });
          if (!updated.count)
            throw new AppError(
              "Connection settings changed. Reload this page before saving.",
              409,
            );
        } else
          await db.connection.create({
            data: { provider, clientId: data.clientId, secret, loginUrl },
          });
        return json({ ok: true });
      }
      if (method === "DELETE") {
        await db.connection.updateMany({
          where: { provider },
          data: {
            tokens: null,
            externalId: null,
            label: null,
            instanceUrl: null,
            expiresAt: null,
            checkedAt: null,
            error: null,
            version: { increment: 1 },
            refreshLeaseUntil: null,
          },
        });
        await setUnsubscribeSync(false);
        if (provider === "salesforce") {
          await setSalesforceSuppressionSync(false);
          await setSalesforcePreferenceSync(false);
        }
        return json({ ok: true });
      }
      if (p[2] === "test" && method === "POST")
        return json(await testConnection(provider));
    }
    if (key === "salesforce/catalog" && method === "GET")
      return json(
        await catalog(
          params.get("kind") ?? "reports",
          (params.get("search") ?? "").slice(0, 100),
          params.get("cursor"),
        ),
      );
    if (key === "salesforce/source" && method === "POST") {
      const data = z
        .object({
          kind: z.enum(["report", "listview", "campaign"]),
          id: z.string(),
        })
        .parse(await body(request));
      return json(await sourceQuery(data.kind, data.id));
    }
    if (key === "salesforce/metadata" && method === "GET") {
      const info = await describe(params.get("object") ?? "Contact");
      return json({
        name: info.name,
        label: info.label,
        fields: info.fields.map((f) => ({
          name: f.name,
          label: f.label,
          type: f.type,
          calculated: f.calculated,
          calculatedFormula:
            info.name === "Contact" ? f.calculatedFormula : undefined,
          relationshipName: f.relationshipName,
          referenceTo: f.referenceTo,
          filterable: f.filterable,
          picklistValues: f.picklistValues,
        })),
        childRelationships: info.childRelationships,
      });
    }
    if (key === "funraisin/sync" && method === "GET")
      return json(await funraisinSyncState());
    if (key === "funraisin/sync" && method === "PUT") {
      ensureAdmin(user);
      const data = z
        .object({ currentYearOnly: z.boolean() })
        .parse(await body(request));
      return json(await setFunraisinCurrentYearOnly(data.currentYearOnly));
    }
    if (key === "funraisin/events" && method === "GET") {
      await funraisinAudienceConnection(undefined, {
        requireCompletedSync: false,
      });
      return json(
        await db.funraisinEvent.findMany({
          orderBy: [{ eventDate: "desc" }, { name: "asc" }],
          select: { id: true, name: true },
        }),
      );
    }
    if (key === "funraisin/preview" && method === "POST") {
      const data = z
        .object({ query: z.string().max(20000) })
        .parse(await body(request));
      return json(await funraisinAudiencePage(data.query, null, 25));
    }
    if (key === "salesforce/preview" && method === "POST") {
      const data = queryBody.parse(await body(request));
      await validatePaths(data.fields);
      const page = await sfQuery(previewQuery(data.query));
      return json({
        records: await enrich(page.records, data.fields),
        sample: true,
        limit: 25,
      });
    }
    if (key === "salesforce/report-preview" && method === "POST") {
      const data = z
        .object({ sourceId: z.string(), fields: queryBody.shape.fields })
        .parse(await body(request));
      await validatePaths(data.fields);
      const source = await sourceQuery("report", data.sourceId);
      if (!source.query) throw new AppError(source.notes.join(" "), 422);
      const page =
        "executionQuery" in source && source.executionQuery
          ? await reportPage(source.executionQuery, null, undefined, true)
          : await sfQuery(previewQuery(source.query));
      return json({
        records: await enrich(page.records, data.fields),
        sample: true,
        limit: 25,
      });
    }
    if (key === "audiences" && method === "GET")
      return json(
        await db.audience.findMany({
          orderBy: { createdAt: "desc" },
          include: {
            runs: {
              orderBy: { createdAt: "desc" },
              take: 1,
              select: {
                id: true,
                status: true,
                processed: true,
                total: true,
                createdAt: true,
                error: true,
              },
            },
          },
        }),
      );
    if (key === "audiences" && method === "POST") {
      const data = queryBody
        .extend({
          name: z.string().trim().min(1).max(120),
          sourceType: z.enum([
            "soql",
            "report",
            "listview",
            "campaign",
            "funraisin",
          ]),
          sourceId: z.string().optional(),
          exclusionAudienceIds: z
            .array(z.string().min(1).max(100))
            .max(100)
            .default([]),
        })
        .parse(await body(request));
      return json(await createAudience(data), 201);
    }
    if (p[0] === "audiences" && p[1]) {
      if (p[2] === "fields" && p.length === 3 && method === "PUT") {
        const { fields } = z
          .object({ fields: z.array(z.string().max(200)).max(30) })
          .parse(await body(request));
        return json(await updateAudienceFields(p[1], fields));
      }
      if (p[2] === "exclusions" && p.length === 3 && method === "PUT") {
        const data = z
          .object({
            exclusionAudienceIds: z.array(z.string().min(1).max(100)).max(100),
          })
          .parse(await body(request));
        return json(
          await updateAudienceExclusions(p[1], data.exclusionAudienceIds),
        );
      }
      if (
        p[2] === "manual-members" &&
        p.length === 3 &&
        ["POST", "DELETE"].includes(method)
      ) {
        const { email } = z
          .object({
            email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
          })
          .parse(await body(request));
        if (method === "POST")
          return json(await addManualMember(p[1], email, user.id), 201);
        await removeManualMember(p[1], email);
        return json({ ok: true });
      }
      if (p.length === 2 && method === "PUT") {
        const data = z
          .object({ query: z.string().max(20000) })
          .parse(await body(request));
        return json(await updateAudienceQuery(p[1], data.query));
      }
      if (p[2] === "pull" && method === "POST")
        return json(
          await startPull(
            p[1],
            Boolean(process.env.CRON_SECRET && process.env.VERCEL),
          ),
        );
      if (p[2] === "deliveries" && method === "POST") {
        const data = z
          .object({
            listId: z.uuid(),
            permissionConfirmed: z.literal(true),
            mappings: z
              .array(
                z.object({
                  source: z.string().min(1).max(200),
                  targetId: z.uuid(),
                }),
              )
              .max(25)
              .default([]),
          })
          .parse(await body(request));
        return json(await startDelivery(p[1], data.listId, data.mappings), 201);
      }
      if (p[2] === "schedule" && method === "PUT") {
        const data = z
          .object({
            listId: z.uuid(),
            permissionConfirmed: z.literal(true),
            mappings: z
              .array(
                z.object({
                  source: z.string().min(1).max(200),
                  targetId: z.uuid(),
                }),
              )
              .max(25)
              .default([]),
            cadence: z.enum(["hours", "daily", "weekly"]),
            intervalHours: z.number().int().min(1).max(168).nullable(),
            localTime: z
              .string()
              .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
              .nullable(),
            weekday: z.number().int().min(0).max(6).nullable(),
            timeZone: z.string().trim().min(1).max(100),
          })
          .parse(await body(request));
        return json(await saveSchedule(p[1], data));
      }
      if (p.length === 2 && method === "GET") {
        const audience = await db.audience.findUnique({
          where: { id: p[1] },
          include: {
            runs: { take: 10, orderBy: { createdAt: "desc" } },
            manualMembers: { orderBy: { email: "asc" } },
            schedule: {
              include: { runs: { take: 10, orderBy: { createdAt: "desc" } } },
            },
          },
        });
        if (!audience) throw new AppError("Audience not found.", 404);
        const complete = await db.pullRun.findFirst({
          where: { audienceId: audience.id, status: "completed" },
          orderBy: { createdAt: "desc" },
        });
        const offset = Math.max(
          0,
          Math.min(150000, Number(params.get("offset")) || 0),
        );
        const search = (params.get("search") ?? "").trim().slice(0, 100);
        const memberWhere = {
          runId: complete?.id ?? "",
          ...(search
            ? {
                OR: [
                  { name: { contains: search, mode: "insensitive" as const } },
                  { email: { contains: search, mode: "insensitive" as const } },
                  {
                    salesforceId: {
                      contains: search,
                      mode: "insensitive" as const,
                    },
                  },
                ],
              }
            : {}),
        };
        const members = complete
          ? await db.audienceMember.findMany({
              where: memberWhere,
              orderBy: { personId: "asc" },
              skip: offset,
              take: 50,
            })
          : [];
        return json({
          ...audience,
          completeRun: complete,
          members,
          memberCount: complete
            ? await db.audienceMember.count({ where: { runId: complete.id } })
            : 0,
          filteredCount: complete
            ? await db.audienceMember.count({ where: memberWhere })
            : 0,
          deliveries: await db.deliveryRun.findMany({
            where: { audienceId: audience.id },
            orderBy: { createdAt: "desc" },
            take: 10,
            include: {
              issues: {
                orderBy: [{ category: "asc" }, { name: "asc" }],
                take: 100,
              },
              _count: { select: { issues: true } },
            },
          }),
          schedulerReady: Boolean(process.env.CRON_SECRET),
          offset,
        });
      }
    }
    if (p[0] === "schedules" && p[1]) {
      if (p[2] === "enabled" && method === "POST") {
        const data = z
          .object({ enabled: z.boolean() })
          .parse(await body(request));
        return json(await setScheduleEnabled(p[1], data.enabled));
      }
      if (p[2] === "run" && method === "POST")
        return json(await runScheduleNow(p[1]), 201);
    }
    if (p[0] === "deliveries" && p[1]) {
      if (p.length === 2 && method === "GET")
        return json(
          await db.deliveryRun.findUniqueOrThrow({
            where: { id: p[1] },
            select: {
              id: true,
              background: true,
              status: true,
              listName: true,
              total: true,
              processed: true,
              submitted: true,
              skipped: true,
              failed: true,
              removed: true,
              activityId: true,
              activityProgress: true,
              error: true,
            },
          }),
        );
      if (p[2] === "step" && method === "POST")
        return json(await deliveryStep(p[1]));
    }
    if (p[0] === "runs" && p[1]) {
      if (p.length === 2 && method === "GET") {
        const run = await db.pullRun.findUnique({ where: { id: p[1] } });
        if (!run) throw new AppError("Pull not found.", 404);
        return json(run);
      }
      if (p[2] === "step" && method === "POST")
        return json(await pullStep(p[1]));
      if (p[2] === "pause" && method === "POST") {
        await db.pullRun.updateMany({
          where: {
            id: p[1],
            background: true,
            status: { in: ["pending", "running"] },
          },
          data: { pauseRequested: true },
        });
        return json({ ok: true });
      }
      if (p[2] === "cancel" && method === "POST") {
        await db.pullRun.updateMany({
          where: { id: p[1], status: { in: ["pending", "running", "paused"] } },
          data: {
            status: "cancelled",
            leaseUntil: null,
            finishedAt: new Date(),
          },
        });
        return json({ ok: true });
      }
    }
    if (key === "constant-contact/lists" && method === "GET")
      return json(
        await providerRequest(
          "constant-contact",
          params.get("cursor") ||
            "/v3/contact_lists?limit=100&include_membership_count=all",
        ),
      );
    if (key === "constant-contact/lists" && method === "POST") {
      const data = z
        .object({
          name: z.string().trim().min(1).max(255),
          description: z.string().max(500).default(""),
        })
        .parse(await body(request));
      return json(
        await providerRequest("constant-contact", "/v3/contact_lists", {
          method: "POST",
          body: JSON.stringify(data),
        }),
        201,
      );
    }
    if (key === "constant-contact/fields" && method === "GET")
      return json(
        await providerRequest(
          "constant-contact",
          params.get("cursor") || "/v3/contact_custom_fields?limit=100",
        ),
      );
    if (key === "constant-contact/campaign-access" && method === "GET") {
      await providerRequest("constant-contact", "/v3/emails?limit=1");
      return json({ ok: true });
    }
    if (
      p[0] === "constant-contact" &&
      p[1] === "lists" &&
      p[2] &&
      p[3] === "members" &&
      method === "GET"
    ) {
      const id = z.uuid().parse(p[2]);
      return json(
        await providerRequest(
          "constant-contact",
          params.get("cursor") ||
            `/v3/contacts?lists=${id}&limit=50&include=custom_fields,list_memberships&status=all`,
        ),
      );
    }
    if (key === "journeys/options" && method === "GET") {
      return json(await journeyBuilderOptions());
    }
    if (key === "journeys" && method === "GET") {
      return json(
        await listJourneys(
          params.get("q") || "",
          params.get("status") || "all",
        ),
      );
    }
    if (key === "journeys" && method === "POST") {
      const data = z
        .object({
          name: z.string().trim().min(1).max(120),
          description: z.string().max(500).optional(),
          blueprintId: z
            .enum(["blank", "welcome", "event_coaching", "donor_thank_you"])
            .optional(),
        })
        .parse(await body(request));
      return json(
        await createJourney({
          name: data.name,
          description: data.description,
          blueprintId: data.blueprintId as JourneyBlueprintId | undefined,
          createdBy: user.id,
        }),
        201,
      );
    }
    if (p[0] === "journeys" && p[1]) {
      const id = z
        .string()
        .regex(/^[a-z0-9]{10,40}$/i, "Invalid journey ID.")
        .parse(p[1]);
      if (p.length === 2 && method === "GET") {
        return json(await getJourney(id, params.get("versionId") || undefined));
      }
      if (p.length === 2 && method === "PATCH") {
        const data = z
          .object({
            name: z.string().trim().min(1).max(120).optional(),
            description: z.string().max(500).optional(),
            reentryPolicy: z.enum(REENTRY_POLICIES).optional(),
            reentryCooldownDays: z
              .number()
              .int()
              .min(1)
              .max(3650)
              .nullable()
              .optional(),
          })
          .parse(await body(request));
        return json(await updateJourneySettings(id, data));
      }
      if (p.length === 2 && method === "DELETE") {
        return json(await deleteJourney(id));
      }
      if (p[2] === "draft" && p.length === 3 && method === "POST") {
        await ensureDraftVersion(id);
        return json(await getJourney(id));
      }
      if (p[2] === "draft" && p.length === 3 && method === "PUT") {
        return json(await saveJourneyDraft(id, await body(request, 500_000)));
      }
      if (p[2] === "validate" && p.length === 3 && method === "POST") {
        const current = await getJourney(id);
        const versionId = current.draftVersionId ?? current.activeVersionId;
        if (!versionId) throw new AppError("Journey has no version.", 404);
        return json({
          issues: await validateVersionEmailsAndGraph(versionId, {
            checkMailgunDomains: true,
          }),
        });
      }
      if (p[2] === "publish" && p.length === 3 && method === "POST") {
        return json(await publishJourney(id, user.id));
      }
      if (p[2] === "status" && p.length === 3 && method === "POST") {
        const data = z
          .object({
            action: z.enum(["pause", "resume", "drain", "stop", "archive"]),
          })
          .parse(await body(request));
        return json(await setJourneyStatus(id, data.action));
      }
      if (p[2] === "results" && p.length === 3 && method === "GET") {
        return json(
          await getJourneyResults(id, params.get("versionId") || undefined),
        );
      }
      if (p[2] === "enrollments" && p.length === 3 && method === "GET") {
        return json(
          await listJourneyEnrollments(id, {
            status: params.get("status") || "all",
            search: params.get("q") || "",
            includeTest: params.get("includeTest") === "1",
            page: Number(params.get("page") || "1") || 1,
          }),
        );
      }
      if (p[2] === "enroll" && p.length === 3 && method === "POST") {
        const data = z
          .object({
            email: z.email().max(254),
            isTest: z.boolean().default(false),
            versionId: z.string().max(64).optional(),
          })
          .parse(await body(request));
        return json(
          await enrollManualOrTest({
            journeyId: id,
            email: data.email,
            isTest: data.isTest,
            versionId: data.versionId,
          }),
          201,
        );
      }
      if (p[2] === "enrollments" && p[3]) {
        const enrollmentId = z
          .string()
          .regex(/^[a-z0-9]{10,40}$/i, "Invalid enrollment ID.")
          .parse(p[3]);
        if (p.length === 4 && method === "GET") {
          return json(await getJourneyEnrollmentDetail(id, enrollmentId));
        }
        if (p[4] === "exit" && p.length === 5 && method === "POST") {
          return json(await exitEnrollmentManually(id, enrollmentId));
        }
        if (p[4] === "advance" && p.length === 5 && method === "POST") {
          return json(await advanceTestEnrollmentNow(id, enrollmentId));
        }
      }
      if (p[2] === "emails" && p[3]) {
        const emailId = z
          .string()
          .regex(/^[a-z0-9]{10,40}$/i, "Invalid email ID.")
          .parse(p[3]);
        if (p.length === 4 && method === "GET") {
          return json(await getJourneyEmail(id, emailId));
        }
        if (p.length === 4 && method === "PATCH") {
          const data = z
            .object({
              name: z.string().max(120).optional(),
              content: z.record(z.string(), z.unknown()).optional(),
              subject: z.string().max(200).optional(),
              preheader: z.string().max(250).optional(),
              fromName: z.string().max(120).optional(),
              fromEmail: z.string().max(254).optional(),
              replyToEmail: z.string().max(254).optional(),
              serviceNotice: z.boolean().optional(),
              preferenceCategoryId: z.string().max(64).nullable().optional(),
              preferenceExclusionIds: z
                .array(z.string().max(64))
                .max(20)
                .optional(),
              footerId: z.string().max(64).nullable().optional(),
            })
            .parse(await body(request, 2_000_000));
          return json(
            await saveJourneyEmail(id, emailId, {
              ...data,
              content: data.content as unknown as TemplateContent | undefined,
            }),
          );
        }
        if (p[4] === "preview" && p.length === 5 && method === "POST") {
          const data = z
            .object({ content: z.record(z.string(), z.unknown()) })
            .parse(await body(request, 2_000_000));
          const email = await getJourneyEmail(id, emailId);
          return json({
            html: await renderCampaignHtml(
              data.content as unknown as TemplateContent,
              (email.footer?.content ??
                null) as unknown as TemplateContent | null,
            ),
          });
        }
        if (p[4] === "test-send" && p.length === 5 && method === "POST") {
          const data = z
            .object({ recipient: z.email().max(254) })
            .parse(await body(request));
          return json(await sendJourneyEmailTest(id, emailId, data.recipient));
        }
        if (p[4] === "apply-template" && p.length === 5 && method === "POST") {
          const data = z
            .object({
              templateId: z.string().min(1).max(64).optional(),
              campaignId: z.string().min(1).max(64).optional(),
            })
            .refine((v) => Boolean(v.templateId) !== Boolean(v.campaignId), {
              message: "Provide either templateId or campaignId.",
            })
            .parse(await body(request));
          return json(await applyTemplateToJourneyEmail(id, emailId, data));
        }
      }
    }
    throw new AppError("Route not found.", 404);
  } catch (error) {
    const safe = publicError(error);
    if (safe.status >= 500)
      console.error("API request failed", {
        path: key,
        method,
        name: error instanceof Error ? error.name : typeof error,
        code: (error as { code?: unknown })?.code,
        causeCode: (error as { cause?: { code?: unknown } })?.cause?.code,
      });
    if (p[0] === "oauth" && p[2] === "callback")
      return NextResponse.redirect(
        `${appUrl()}/connections?error=${encodeURIComponent(safe.error)}`,
      );
    const categorySaveTimedOut =
      p[0] === "preferences" &&
      p[1] === "categories" &&
      (method === "POST" || method === "PATCH") &&
      (error as { code?: string })?.code === "P2024";
    return json(
      {
        error: categorySaveTimedOut
          ? `Category wasn’t saved. ${safe.error} Try saving again.`
          : safe.error,
      },
      safe.status,
    );
  }
}
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
