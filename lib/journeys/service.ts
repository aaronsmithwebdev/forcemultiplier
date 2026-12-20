import { Prisma } from "@prisma/client";
import {
  createDefaultTemplateContent,
  type TemplateContent,
} from "@templatical/types";
import { db } from "../db";
import { normalizedEmail } from "../email";
import { renderCampaignHtml, sendMailgunTest } from "../campaign-email";
import { prepareMailgunHtml } from "../campaign-sends";
import { getDefaultFooter, normalizeFooterContent } from "../email-footers";
import { AppError } from "../errors";
import { mailgunStatus, resolveMailgunSendingDomain } from "../mailgun";
import { validatePreferenceCategories } from "../preferences";
import { connection } from "../providers";
import { defaultTimeZone } from "../time-zone";
import {
  enrollPerson,
  evaluateJourneyTriggers,
  processEnrollment,
} from "./engine";
import {
  EMPTY_QUERY_GROUP,
  getJourneyBlueprint,
  JOURNEY_BLUEPRINTS,
  journeyExitRulesSchema,
  journeyGoalSchema,
  journeySendWindowSchema,
  journeyStepSchema,
  journeyTriggerSchema,
  journeyVersionPatchSchema,
  REENTRY_POLICIES,
  validateJourneyGraph,
  type JourneyBlueprintId,
  type JourneyStep,
  type JourneyValidationIssue,
  type ReentryPolicy,
} from "./schema";

const DEFAULT_FROM_NAME = "Mito Foundation";
const DEFAULT_FROM_EMAIL = "communications@mito.org.au";

async function currentOrgId() {
  const sf = await connection("salesforce");
  return sf.externalId ?? "local";
}

function starterEmailContent(): TemplateContent {
  return createDefaultTemplateContent();
}

export async function listJourneys(search = "", status = "all") {
  const rows = await db.journey.findMany({
    where: {
      ...(search.trim()
        ? {
            name: {
              contains: search.trim().slice(0, 100),
              mode: "insensitive",
            },
          }
        : {}),
      ...(status !== "all" ? { status } : { status: { not: "archived" } }),
    },
    orderBy: { updatedAt: "desc" },
    include: {
      versions: {
        orderBy: { versionNumber: "desc" },
        select: {
          id: true,
          versionNumber: true,
          status: true,
          trigger: true,
          steps: true,
          publishedAt: true,
        },
      },
    },
  });

  const journeyIds = rows.map((r) => r.id);
  const [enrollmentStats, deliveryStats] = journeyIds.length
    ? await Promise.all([
        db.$queryRaw<
          {
            journeyId: string;
            total: bigint;
            active: bigint;
            completed: bigint;
            exited: bigint;
            goals: bigint;
          }[]
        >(Prisma.sql`
          SELECT
            "journeyId",
            COUNT(*) AS total,
            COUNT(*) FILTER (WHERE status = 'active') AS active,
            COUNT(*) FILTER (WHERE status = 'completed') AS completed,
            COUNT(*) FILTER (WHERE status = 'exited') AS exited,
            COUNT(*) FILTER (WHERE "goalAchievedAt" IS NOT NULL) AS goals
          FROM "forcemultiplier"."JourneyEnrollment"
          WHERE "journeyId" IN (${Prisma.join(journeyIds)}) AND NOT "isTest"
          GROUP BY "journeyId"
        `),
        db.$queryRaw<
          {
            journeyId: string;
            sent: bigint;
            delivered: bigint;
            opened: bigint;
            clicked: bigint;
          }[]
        >(Prisma.sql`
          SELECT
            d."journeyId",
            COUNT(*) FILTER (WHERE d.status IN ('submitted','delivered','bounced','complained')) AS sent,
            COUNT(*) FILTER (WHERE d."deliveredAt" IS NOT NULL) AS delivered,
            COUNT(*) FILTER (WHERE d."openedAt" IS NOT NULL) AS opened,
            COUNT(*) FILTER (WHERE d."clickedAt" IS NOT NULL) AS clicked
          FROM "forcemultiplier"."JourneyDelivery" d
          JOIN "forcemultiplier"."JourneyEnrollment" e ON e.id = d."enrollmentId"
          WHERE d."journeyId" IN (${Prisma.join(journeyIds)}) AND NOT e."isTest"
          GROUP BY d."journeyId"
        `),
      ])
    : [[], []];

  const enrollByJourney = new Map(enrollmentStats.map((s) => [s.journeyId, s]));
  const delivByJourney = new Map(deliveryStats.map((s) => [s.journeyId, s]));

  return rows.map((journey) => {
    const primaryVersion =
      journey.versions.find((v) => v.id === journey.activeVersionId) ??
      journey.versions.find((v) => v.id === journey.draftVersionId) ??
      journey.versions[0] ??
      null;
    const eStats = enrollByJourney.get(journey.id);
    const dStats = delivByJourney.get(journey.id);
    const sent = Number(dStats?.sent ?? 0);
    const delivered = Number(dStats?.delivered ?? 0);
    const opened = Number(dStats?.opened ?? 0);
    const clicked = Number(dStats?.clicked ?? 0);
    const basis = delivered > 0 ? delivered : sent;
    return {
      id: journey.id,
      name: journey.name,
      description: journey.description,
      status: journey.status,
      reentryPolicy: journey.reentryPolicy,
      activeVersionId: journey.activeVersionId,
      draftVersionId: journey.draftVersionId,
      lastEvaluatedAt: journey.lastEvaluatedAt,
      lastError: journey.lastError,
      createdAt: journey.createdAt,
      updatedAt: journey.updatedAt,
      triggerType:
        primaryVersion &&
        typeof primaryVersion.trigger === "object" &&
        primaryVersion.trigger &&
        "type" in primaryVersion.trigger
          ? String((primaryVersion.trigger as { type: unknown }).type)
          : "manual",
      stepCount: Array.isArray(primaryVersion?.steps)
        ? primaryVersion.steps.length
        : 0,
      versionNumber: primaryVersion?.versionNumber ?? 1,
      publishedAt: primaryVersion?.publishedAt ?? null,
      metrics: {
        totalEntered: Number(eStats?.total ?? 0),
        active: Number(eStats?.active ?? 0),
        completed: Number(eStats?.completed ?? 0),
        exited: Number(eStats?.exited ?? 0),
        goals: Number(eStats?.goals ?? 0),
        sent,
        delivered,
        opened,
        clicked,
        openRate: basis > 0 ? Math.round((opened / basis) * 1000) / 10 : 0,
        clickRate: basis > 0 ? Math.round((clicked / basis) * 1000) / 10 : 0,
      },
    };
  });
}

export async function createJourney(input: {
  name: string;
  description?: string;
  blueprintId?: JourneyBlueprintId;
  createdBy: string;
}) {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new AppError("Enter a journey name.", 400);

  const [orgId, defaultFooter, settings] = await Promise.all([
    currentOrgId(),
    getDefaultFooter(),
    db.workspaceSettings.findUnique({
      where: { id: "workspace" },
      select: { timeZone: true },
    }),
  ]);
  const blueprint = getJourneyBlueprint(input.blueprintId);
  const tz = settings?.timeZone || defaultTimeZone;

  return db.$transaction(async (tx) => {
    const journey = await tx.journey.create({
      data: {
        name,
        description: (input.description ?? "").trim().slice(0, 500),
        status: "draft",
        orgId,
        reentryPolicy: "once_ever",
        createdBy: input.createdBy,
      },
    });

    const version = await tx.journeyVersion.create({
      data: {
        journeyId: journey.id,
        versionNumber: 1,
        status: "draft",
        trigger: blueprint.trigger as unknown as Prisma.InputJsonValue,
        entryStepId: blueprint.entryStepId,
        steps: blueprint.steps as unknown as Prisma.InputJsonValue,
        exitRules: blueprint.exitRules as unknown as Prisma.InputJsonValue,
        sendWindow: {
          ...(blueprint.sendWindow ?? {
            enabled: false,
            daysOfWeek: [1, 2, 3, 4, 5],
            startHour: 8,
            endHour: 19,
          }),
          timeZone: tz,
        } as unknown as Prisma.InputJsonValue,
      },
    });

    for (const emailSpec of blueprint.emails) {
      await tx.journeyEmail.create({
        data: {
          journeyId: journey.id,
          versionId: version.id,
          stepId: emailSpec.stepId,
          name: emailSpec.name,
          subject: emailSpec.subject,
          fromName: DEFAULT_FROM_NAME,
          fromEmail: DEFAULT_FROM_EMAIL,
          replyToEmail: DEFAULT_FROM_EMAIL,
          footerId: defaultFooter?.id ?? null,
          content: starterEmailContent() as unknown as Prisma.InputJsonValue,
        },
      });
    }

    return tx.journey.update({
      where: { id: journey.id },
      data: { draftVersionId: version.id },
    });
  });
}

export async function getStepMetrics(journeyId: string, versionId: string) {
  const [waitingRows, logRows, deliveryRows] = await Promise.all([
    db.$queryRaw<{ stepId: string; waiting: bigint }[]>(Prisma.sql`
      SELECT "currentStepId" AS "stepId", COUNT(*) AS waiting
      FROM "forcemultiplier"."JourneyEnrollment"
      WHERE "journeyId" = ${journeyId}
        AND "versionId" = ${versionId}
        AND status = 'active'
        AND "currentStepId" IS NOT NULL
        AND NOT "isTest"
      GROUP BY "currentStepId"
    `),
    db.$queryRaw<{ stepId: string; outcome: string; count: bigint }[]>(
      Prisma.sql`
        SELECT l."stepId", l.outcome, COUNT(*) AS count
        FROM "forcemultiplier"."JourneyStepLog" l
        JOIN "forcemultiplier"."JourneyEnrollment" e ON e.id = l."enrollmentId"
        WHERE l."journeyId" = ${journeyId}
          AND l."versionId" = ${versionId}
          AND NOT e."isTest"
        GROUP BY l."stepId", l.outcome
      `,
    ),
    db.$queryRaw<
      {
        stepId: string;
        sent: bigint;
        delivered: bigint;
        bounced: bigint;
        unsubscribed: bigint;
        opened: bigint;
        proxyOpened: bigint;
        clicked: bigint;
        failed: bigint;
      }[]
    >(Prisma.sql`
      SELECT
        d."stepId",
        COUNT(*) FILTER (WHERE d.status IN ('submitted','delivered','bounced','complained')) AS sent,
        COUNT(*) FILTER (WHERE d."deliveredAt" IS NOT NULL) AS delivered,
        COUNT(*) FILTER (WHERE d."bouncedAt" IS NOT NULL) AS bounced,
        COUNT(*) FILTER (WHERE d."unsubscribedAt" IS NOT NULL) AS unsubscribed,
        COUNT(*) FILTER (WHERE d."openedAt" IS NOT NULL) AS opened,
        COUNT(*) FILTER (WHERE d."openedAt" IS NULL AND d."proxyOpenedAt" IS NOT NULL) AS "proxyOpened",
        COUNT(*) FILTER (WHERE d."clickedAt" IS NOT NULL) AS clicked,
        COUNT(*) FILTER (WHERE d.status = 'failed') AS failed
      FROM "forcemultiplier"."JourneyDelivery" d
      JOIN "forcemultiplier"."JourneyEnrollment" e ON e.id = d."enrollmentId"
      WHERE d."journeyId" = ${journeyId}
        AND d."versionId" = ${versionId}
        AND NOT e."isTest"
      GROUP BY d."stepId"
    `),
  ]);

  const byStep: Record<
    string,
    {
      waiting: number;
      sent: number;
      delivered: number;
      bounced: number;
      unsubscribed: number;
      opened: number;
      proxyOpened: number;
      clicked: number;
      skipped: number;
      exited: number;
      failed: number;
      branchedYes: number;
      branchedNo: number;
      waited: number;
    }
  > = {};

  const ensure = (stepId: string) => {
    if (!byStep[stepId]) {
      byStep[stepId] = {
        waiting: 0,
        sent: 0,
        delivered: 0,
        bounced: 0,
        unsubscribed: 0,
        opened: 0,
        proxyOpened: 0,
        clicked: 0,
        skipped: 0,
        exited: 0,
        failed: 0,
        branchedYes: 0,
        branchedNo: 0,
        waited: 0,
      };
    }
    return byStep[stepId]!;
  };

  for (const row of waitingRows) {
    ensure(row.stepId).waiting = Number(row.waiting);
  }
  for (const row of logRows) {
    const entry = ensure(row.stepId);
    const n = Number(row.count);
    if (row.outcome === "skipped") entry.skipped += n;
    else if (row.outcome === "exited") entry.exited += n;
    else if (row.outcome === "branched_yes") entry.branchedYes += n;
    else if (row.outcome === "branched_no") entry.branchedNo += n;
    else if (row.outcome === "waited") entry.waited += n;
  }
  for (const row of deliveryRows) {
    const entry = ensure(row.stepId);
    entry.sent = Number(row.sent);
    entry.delivered = Number(row.delivered);
    entry.bounced = Number(row.bounced);
    entry.unsubscribed = Number(row.unsubscribed);
    entry.opened = Number(row.opened);
    entry.proxyOpened = Number(row.proxyOpened);
    entry.clicked = Number(row.clicked);
    entry.failed = Number(row.failed);
  }

  return byStep;
}

export async function getJourney(id: string, requestedVersionId?: string) {
  const journey = await db.journey.findUnique({
    where: { id },
    include: {
      versions: {
        orderBy: { versionNumber: "desc" },
        include: {
          emails: {
            select: {
              id: true,
              stepId: true,
              name: true,
              subject: true,
              preheader: true,
              fromName: true,
              fromEmail: true,
              replyToEmail: true,
              serviceNotice: true,
              preferenceCategoryId: true,
              preferenceExclusionIds: true,
              footerId: true,
              updatedAt: true,
            },
          },
        },
      },
    },
  });
  if (!journey) throw new AppError("Journey not found.", 404);

  const selectedVersion =
    (requestedVersionId
      ? journey.versions.find((v) => v.id === requestedVersionId)
      : null) ??
    journey.versions.find((v) => v.id === journey.draftVersionId) ??
    journey.versions.find((v) => v.id === journey.activeVersionId) ??
    journey.versions[0] ??
    null;

  const stepMetrics = selectedVersion
    ? await getStepMetrics(journey.id, selectedVersion.id)
    : {};

  const validation = selectedVersion
    ? await validateVersionEmailsAndGraph(selectedVersion.id, {
        checkMailgunDomains: false,
      })
    : [];

  return {
    id: journey.id,
    name: journey.name,
    description: journey.description,
    status: journey.status,
    orgId: journey.orgId,
    reentryPolicy: journey.reentryPolicy,
    reentryCooldownDays: journey.reentryCooldownDays,
    activeVersionId: journey.activeVersionId,
    draftVersionId: journey.draftVersionId,
    lastEvaluatedAt: journey.lastEvaluatedAt,
    lastError: journey.lastError,
    createdBy: journey.createdBy,
    createdAt: journey.createdAt,
    updatedAt: journey.updatedAt,
    versions: journey.versions.map((v) => ({
      id: v.id,
      versionNumber: v.versionNumber,
      status: v.status,
      publishedAt: v.publishedAt,
      publishedBy: v.publishedBy,
      updatedAt: v.updatedAt,
    })),
    selectedVersion,
    stepMetrics,
    validation,
  };
}

export async function updateJourneySettings(
  id: string,
  patch: {
    name?: string;
    description?: string;
    reentryPolicy?: ReentryPolicy;
    reentryCooldownDays?: number | null;
  },
) {
  const journey = await db.journey.findUnique({ where: { id } });
  if (!journey) throw new AppError("Journey not found.", 404);
  const data: Prisma.JourneyUpdateInput = {};
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim().slice(0, 120);
    if (!trimmed) throw new AppError("Journey name cannot be empty.", 400);
    data.name = trimmed;
  }
  if (patch.description !== undefined) {
    data.description = patch.description.trim().slice(0, 500);
  }
  if (patch.reentryPolicy !== undefined) {
    if (!(REENTRY_POLICIES as readonly string[]).includes(patch.reentryPolicy))
      throw new AppError("Invalid re-entry policy.", 400);
    data.reentryPolicy = patch.reentryPolicy;
  }
  if (patch.reentryCooldownDays !== undefined) {
    data.reentryCooldownDays =
      patch.reentryCooldownDays === null
        ? null
        : Math.max(1, Math.min(3650, Math.round(patch.reentryCooldownDays)));
  }
  return db.journey.update({ where: { id }, data });
}

export async function ensureDraftVersion(journeyId: string) {
  const journey = await db.journey.findUnique({
    where: { id: journeyId },
    include: {
      versions: {
        orderBy: { versionNumber: "desc" },
        include: { emails: true },
      },
    },
  });
  if (!journey) throw new AppError("Journey not found.", 404);

  if (journey.draftVersionId) {
    const existingDraft = journey.versions.find(
      (v) => v.id === journey.draftVersionId && v.status === "draft",
    );
    if (existingDraft) return existingDraft;
  }

  const base =
    journey.versions.find((v) => v.id === journey.activeVersionId) ??
    journey.versions[0];
  const nextNumber = (journey.versions[0]?.versionNumber ?? 0) + 1;

  return db.$transaction(async (tx) => {
    const draft = await tx.journeyVersion.create({
      data: {
        journeyId: journey.id,
        versionNumber: nextNumber,
        status: "draft",
        trigger: (base?.trigger ?? {
          type: "manual",
        }) as Prisma.InputJsonValue,
        entryStepId: base?.entryStepId ?? null,
        steps: (base?.steps ?? []) as Prisma.InputJsonValue,
        exitRules: (base?.exitRules ?? {
          exitOnUnsubscribe: true,
          exitAudienceIds: [],
          exitOnFunraisinDonation: { enabled: false, eventIds: [] },
          contactRules: EMPTY_QUERY_GROUP,
        }) as Prisma.InputJsonValue,
        goal: (base?.goal ?? null) as Prisma.InputJsonValue,
        sendWindow: (base?.sendWindow ?? null) as Prisma.InputJsonValue,
      },
    });

    for (const email of base?.emails ?? []) {
      await tx.journeyEmail.create({
        data: {
          journeyId: journey.id,
          versionId: draft.id,
          stepId: email.stepId,
          name: email.name,
          content: email.content as Prisma.InputJsonValue,
          subject: email.subject,
          preheader: email.preheader,
          fromName: email.fromName,
          fromEmail: email.fromEmail,
          replyToEmail: email.replyToEmail,
          serviceNotice: email.serviceNotice,
          preferenceCategoryId: email.preferenceCategoryId,
          preferenceExclusionIds: email.preferenceExclusionIds,
          footerId: email.footerId,
        },
      });
    }

    await tx.journey.update({
      where: { id: journey.id },
      data: { draftVersionId: draft.id },
    });

    return tx.journeyVersion.findUniqueOrThrow({
      where: { id: draft.id },
      include: { emails: true },
    });
  });
}

export async function saveJourneyDraft(journeyId: string, rawPatch: unknown) {
  const patch = journeyVersionPatchSchema.parse(rawPatch);
  const draft = await ensureDraftVersion(journeyId);

  const nextSteps = patch.steps ?? journeyStepSchema.array().parse(draft.steps);
  const nextEntryStepId =
    patch.entryStepId !== undefined ? patch.entryStepId : draft.entryStepId;
  const nextTrigger =
    patch.trigger ?? journeyTriggerSchema.parse(draft.trigger);

  const graphIssues = validateJourneyGraph(nextEntryStepId, nextSteps, {
    requirePublishable: false,
    trigger: nextTrigger,
  });
  const hardError = graphIssues.find((i) => i.level === "error");
  if (hardError) throw new AppError(hardError.message, 422);

  const defaultFooter = await getDefaultFooter();

  await db.$transaction(async (tx) => {
    await tx.journeyVersion.update({
      where: { id: draft.id },
      data: {
        ...(patch.trigger !== undefined
          ? { trigger: patch.trigger as unknown as Prisma.InputJsonValue }
          : {}),
        ...(patch.entryStepId !== undefined
          ? { entryStepId: patch.entryStepId }
          : {}),
        ...(patch.steps !== undefined
          ? { steps: patch.steps as unknown as Prisma.InputJsonValue }
          : {}),
        ...(patch.exitRules !== undefined
          ? { exitRules: patch.exitRules as unknown as Prisma.InputJsonValue }
          : {}),
        ...(patch.goal !== undefined
          ? { goal: patch.goal as unknown as Prisma.InputJsonValue }
          : {}),
        ...(patch.sendWindow !== undefined
          ? { sendWindow: patch.sendWindow as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });

    if (patch.steps !== undefined) {
      const emailStepIds = new Set(
        nextSteps.filter((s) => s.type === "send_email").map((s) => s.id),
      );
      const existingEmails = await tx.journeyEmail.findMany({
        where: { versionId: draft.id },
        select: { id: true, stepId: true },
      });
      const existingByStep = new Map(existingEmails.map((e) => [e.stepId, e]));

      // Remove emails for deleted send_email steps.
      const toDelete = existingEmails
        .filter((e) => !emailStepIds.has(e.stepId))
        .map((e) => e.id);
      if (toDelete.length) {
        await tx.journeyEmail.deleteMany({ where: { id: { in: toDelete } } });
      }

      // Create starter JourneyEmail rows for newly added send_email steps.
      for (const step of nextSteps) {
        if (step.type !== "send_email") continue;
        if (!existingByStep.has(step.id)) {
          await tx.journeyEmail.create({
            data: {
              journeyId,
              versionId: draft.id,
              stepId: step.id,
              name: step.label,
              subject: "",
              fromName: DEFAULT_FROM_NAME,
              fromEmail: DEFAULT_FROM_EMAIL,
              replyToEmail: DEFAULT_FROM_EMAIL,
              footerId: defaultFooter?.id ?? null,
              content:
                starterEmailContent() as unknown as Prisma.InputJsonValue,
            },
          });
        } else {
          await tx.journeyEmail.update({
            where: { id: existingByStep.get(step.id)!.id },
            data: { name: step.label },
          });
        }
      }
    }
  });

  return getJourney(journeyId, draft.id);
}

export async function validateVersionEmailsAndGraph(
  versionId: string,
  options: { checkMailgunDomains?: boolean } = {},
): Promise<JourneyValidationIssue[]> {
  const version = await db.journeyVersion.findUnique({
    where: { id: versionId },
    include: {
      emails: { include: { footer: { select: { content: true } } } },
    },
  });
  if (!version) throw new AppError("Journey version not found.", 404);

  const trigger = journeyTriggerSchema.parse(version.trigger);
  const steps = journeyStepSchema.array().parse(version.steps);
  const issues = validateJourneyGraph(version.entryStepId, steps, {
    requirePublishable: true,
    trigger,
  });

  const emailsByStep = new Map(version.emails.map((e) => [e.stepId, e]));
  const domains = options.checkMailgunDomains
    ? (await mailgunStatus()).domains
    : null;

  for (const step of steps) {
    if (step.type !== "send_email") continue;
    const email = emailsByStep.get(step.id);
    if (!email) {
      issues.push({
        level: "error",
        stepId: step.id,
        message: `Email "${step.label}" has not been created yet.`,
      });
      continue;
    }
    if (!email.subject.trim()) {
      issues.push({
        level: "error",
        stepId: step.id,
        message: `Email "${step.label}" needs a subject line.`,
      });
    }
    if (!email.fromName.trim() || !email.fromEmail.trim()) {
      issues.push({
        level: "error",
        stepId: step.id,
        message: `Email "${step.label}" needs a From name and From email.`,
      });
    } else if (domains) {
      const resolved = resolveMailgunSendingDomain(
        email.fromEmail,
        email.serviceNotice ? "service" : "marketing",
        domains,
      );
      if (!resolved) {
        issues.push({
          level: "error",
          stepId: step.id,
          message: `Email "${step.label}" From address (${email.fromEmail}) does not align with a verified Mailgun sending domain.`,
        });
      }
    }
    if (!email.replyToEmail.trim()) {
      issues.push({
        level: "error",
        stepId: step.id,
        message: `Email "${step.label}" needs a Reply-To email.`,
      });
    }

    if (options.checkMailgunDomains) {
      try {
        const html = await renderCampaignHtml(
          email.content as unknown as TemplateContent,
          email.footer?.content
            ? normalizeFooterContent(email.footer.content)
            : null,
        );
        prepareMailgunHtml(html, { serviceNotice: email.serviceNotice });
      } catch (error) {
        issues.push({
          level: "error",
          stepId: step.id,
          message: `Email "${step.label}": ${error instanceof Error ? error.message : "Failed to render email."}`,
        });
      }
    }
  }

  return issues;
}

export async function publishJourney(journeyId: string, userId: string) {
  const journey = await db.journey.findUnique({ where: { id: journeyId } });
  if (!journey) throw new AppError("Journey not found.", 404);
  if (!journey.draftVersionId) {
    throw new AppError("There are no draft changes to publish.", 409);
  }

  const issues = await validateVersionEmailsAndGraph(journey.draftVersionId, {
    checkMailgunDomains: true,
  });
  const errors = issues.filter((i) => i.level === "error");
  if (errors.length) {
    throw new AppError(errors.map((e) => e.message).join(" "), 422);
  }

  const now = new Date();
  await db.$transaction(async (tx) => {
    if (journey.activeVersionId) {
      await tx.journeyVersion.update({
        where: { id: journey.activeVersionId },
        data: { status: "retired" },
      });
    }
    await tx.journeyVersion.update({
      where: { id: journey.draftVersionId! },
      data: {
        status: "published",
        publishedAt: now,
        publishedBy: userId,
      },
    });
    await tx.journey.update({
      where: { id: journey.id },
      data: {
        status: "active",
        activeVersionId: journey.draftVersionId,
        draftVersionId: null,
        lastError: null,
      },
    });
  });

  // Run an immediate non-blocking trigger pass when publishing so audience/existing entries appear promptly.
  try {
    await evaluateJourneyTriggers(journeyId);
  } catch {
    // Cron will retry if evaluation had a transient issue.
  }

  return getJourney(journeyId);
}

export async function setJourneyStatus(
  journeyId: string,
  action: "pause" | "resume" | "drain" | "stop" | "archive",
) {
  const journey = await db.journey.findUnique({ where: { id: journeyId } });
  if (!journey) throw new AppError("Journey not found.", 404);

  if (action === "pause") {
    if (!["active", "draining"].includes(journey.status)) {
      throw new AppError(
        "Only an active or draining journey can be paused.",
        409,
      );
    }
    await db.journey.update({
      where: { id: journeyId },
      data: { status: "paused" },
    });
  } else if (action === "resume") {
    if (!journey.activeVersionId) {
      throw new AppError(
        "Publish a draft version before activating this journey.",
        409,
      );
    }
    await db.journey.update({
      where: { id: journeyId },
      data: { status: "active", lastError: null },
    });
    await db.journeyEnrollment.updateMany({
      where: { journeyId, status: "active" },
      data: { nextRunAt: new Date() },
    });
  } else if (action === "drain") {
    if (journey.status !== "active") {
      throw new AppError("Only an active journey can stop new entries.", 409);
    }
    await db.journey.update({
      where: { id: journeyId },
      data: { status: "draining" },
    });
  } else if (action === "stop") {
    await db.$transaction([
      db.journey.update({
        where: { id: journeyId },
        data: { status: "paused" },
      }),
      db.journeyEnrollment.updateMany({
        where: { journeyId, status: "active" },
        data: {
          status: "canceled",
          exitReason: "Stopped by staff",
          completedAt: new Date(),
          leaseUntil: null,
        },
      }),
    ]);
  } else if (action === "archive") {
    await db.$transaction([
      db.journey.update({
        where: { id: journeyId },
        data: { status: "archived" },
      }),
      db.journeyEnrollment.updateMany({
        where: { journeyId, status: "active" },
        data: {
          status: "canceled",
          exitReason: "Journey archived",
          completedAt: new Date(),
          leaseUntil: null,
        },
      }),
    ]);
  }

  return getJourney(journeyId);
}

export async function deleteJourney(journeyId: string) {
  const journey = await db.journey.findUnique({ where: { id: journeyId } });
  if (!journey) throw new AppError("Journey not found.", 404);
  const deliveries = await db.journeyDelivery.count({
    where: { journeyId, enrollment: { isTest: false } },
  });
  if (deliveries > 0) {
    throw new AppError(
      "This journey has sent real emails. Archive it instead of deleting to keep audit history.",
      409,
    );
  }
  await db.journey.delete({ where: { id: journeyId } });
  return { deleted: true };
}

export async function getJourneyEmail(journeyId: string, emailId: string) {
  const email = await db.journeyEmail.findFirst({
    where: { id: emailId, journeyId },
    include: {
      journey: { select: { id: true, name: true, status: true } },
      version: { select: { id: true, versionNumber: true, status: true } },
      footer: {
        select: { id: true, name: true, content: true, isDefault: true },
      },
    },
  });
  if (!email) throw new AppError("Journey email not found.", 404);
  return email;
}

export async function saveJourneyEmail(
  journeyId: string,
  emailId: string,
  patch: Partial<{
    name: string;
    content: TemplateContent;
    subject: string;
    preheader: string;
    fromName: string;
    fromEmail: string;
    replyToEmail: string;
    serviceNotice: boolean;
    preferenceCategoryId: string | null;
    preferenceExclusionIds: string[];
    footerId: string | null;
  }>,
) {
  const existing = await db.journeyEmail.findFirst({
    where: { id: emailId, journeyId },
    include: { version: { select: { status: true } } },
  });
  if (!existing) throw new AppError("Journey email not found.", 404);
  if (existing.version.status !== "draft") {
    throw new AppError(
      "Published journey emails are immutable. Create a new draft version to edit this email.",
      409,
    );
  }

  if (
    patch.preferenceCategoryId !== undefined ||
    patch.preferenceExclusionIds !== undefined
  ) {
    const categoryId =
      patch.preferenceCategoryId !== undefined
        ? patch.preferenceCategoryId
        : existing.preferenceCategoryId;
    const exclusions =
      patch.preferenceExclusionIds !== undefined
        ? patch.preferenceExclusionIds
        : existing.preferenceExclusionIds;
    const ids = [...(categoryId ? [categoryId] : []), ...exclusions];
    await validatePreferenceCategories(ids);
  }

  return db.journeyEmail.update({
    where: { id: existing.id },
    data: {
      ...(patch.name !== undefined
        ? { name: patch.name.trim().slice(0, 120) || "Email" }
        : {}),
      ...(patch.content !== undefined
        ? { content: patch.content as unknown as Prisma.InputJsonValue }
        : {}),
      ...(patch.subject !== undefined
        ? { subject: patch.subject.slice(0, 200) }
        : {}),
      ...(patch.preheader !== undefined
        ? { preheader: patch.preheader.slice(0, 250) }
        : {}),
      ...(patch.fromName !== undefined
        ? { fromName: patch.fromName.slice(0, 120) }
        : {}),
      ...(patch.fromEmail !== undefined
        ? { fromEmail: patch.fromEmail.trim().slice(0, 254) }
        : {}),
      ...(patch.replyToEmail !== undefined
        ? { replyToEmail: patch.replyToEmail.trim().slice(0, 254) }
        : {}),
      ...(patch.serviceNotice !== undefined
        ? { serviceNotice: patch.serviceNotice }
        : {}),
      ...(patch.preferenceCategoryId !== undefined
        ? { preferenceCategoryId: patch.preferenceCategoryId || null }
        : {}),
      ...(patch.preferenceExclusionIds !== undefined
        ? { preferenceExclusionIds: patch.preferenceExclusionIds }
        : {}),
      ...(patch.footerId !== undefined
        ? { footerId: patch.footerId || null }
        : {}),
    },
    include: {
      footer: {
        select: { id: true, name: true, content: true, isDefault: true },
      },
    },
  });
}

export async function applyTemplateToJourneyEmail(
  journeyId: string,
  emailId: string,
  source: { templateId?: string; campaignId?: string },
) {
  const email = await db.journeyEmail.findFirst({
    where: { id: emailId, journeyId },
    include: { version: { select: { status: true } } },
  });
  if (!email) throw new AppError("Journey email not found.", 404);
  if (email.version.status !== "draft") {
    throw new AppError("Only draft journey emails can be modified.", 409);
  }

  if (source.templateId) {
    const template = await db.emailTemplate.findUnique({
      where: { id: source.templateId },
    });
    if (!template) throw new AppError("Email template not found.", 404);
    return db.journeyEmail.update({
      where: { id: email.id },
      data: { content: template.content as Prisma.InputJsonValue },
    });
  }

  if (source.campaignId) {
    const campaign = await db.campaign.findUnique({
      where: { id: source.campaignId },
      select: {
        content: true,
        subject: true,
        preheader: true,
        footerId: true,
      },
    });
    if (!campaign) throw new AppError("Campaign not found.", 404);
    return db.journeyEmail.update({
      where: { id: email.id },
      data: {
        content: campaign.content as Prisma.InputJsonValue,
        footerId: campaign.footerId,
        ...(!email.subject.trim() && campaign.subject.trim()
          ? { subject: campaign.subject }
          : {}),
        ...(!email.preheader.trim() && campaign.preheader.trim()
          ? { preheader: campaign.preheader }
          : {}),
      },
    });
  }

  throw new AppError("Choose a template or campaign to copy.", 400);
}

export async function sendJourneyEmailTest(
  journeyId: string,
  emailId: string,
  recipient: string,
) {
  const email = await db.journeyEmail.findFirst({
    where: { id: emailId, journeyId },
    include: { footer: { select: { content: true } } },
  });
  if (!email) throw new AppError("Journey email not found.", 404);
  const to = normalizedEmail(recipient);
  if (!to) throw new AppError("Enter a valid test recipient email.", 400);
  if (
    !email.subject.trim() ||
    !email.fromEmail.trim() ||
    !email.fromName.trim()
  ) {
    throw new AppError(
      "Set Subject, From name, and From email before sending a test.",
      409,
    );
  }
  return sendMailgunTest(
    {
      subject: email.subject,
      fromName: email.fromName,
      fromEmail: email.fromEmail,
      replyToEmail: email.replyToEmail || email.fromEmail,
      footerContent: email.footer?.content
        ? normalizeFooterContent(email.footer.content)
        : null,
    },
    to,
    email.content as unknown as TemplateContent,
  );
}

export async function enrollManualOrTest(input: {
  journeyId: string;
  email: string;
  isTest: boolean;
  versionId?: string;
}) {
  const address = normalizedEmail(input.email);
  if (!address) throw new AppError("Enter a valid email address.", 400);

  const journey = await db.journey.findUnique({
    where: { id: input.journeyId },
  });
  if (!journey) throw new AppError("Journey not found.", 404);

  const targetVersionId =
    input.versionId ??
    (input.isTest
      ? (journey.draftVersionId ?? journey.activeVersionId)
      : journey.activeVersionId);
  if (!targetVersionId) {
    throw new AppError(
      input.isTest
        ? "This journey has no version to test."
        : "Publish this journey before enrolling live contacts.",
      409,
    );
  }

  const version = await db.journeyVersion.findUnique({
    where: { id: targetVersionId },
  });
  if (!version || !version.entryStepId) {
    throw new AppError("Add at least one step before enrolling.", 409);
  }

  // Find or create a Person for the email address.
  let person = await db.person.findFirst({
    where: { orgId: journey.orgId, email: address, mergedIntoId: null },
  });
  if (!person) {
    person = await db.person.create({
      data: {
        orgId: journey.orgId,
        email: address,
        firstName: address.split("@")[0]?.slice(0, 60) || "Test",
        source: input.isTest ? "journey_test" : "journey_manual",
      },
    });
  }

  const key = `${input.isTest ? "test" : "manual"}:${person.id}:${Date.now()}`;
  const enrollment = await enrollPerson({
    journey,
    version,
    personId: person.id,
    email: address,
    enrollmentKey: key,
    isTest: input.isTest,
  });
  if (!enrollment) {
    throw new AppError(
      "This contact is not eligible to re-enter this journey under its re-entry policy.",
      409,
    );
  }

  // Advance immediately so the user sees immediate progress.
  await processEnrollment(enrollment.id);

  return db.journeyEnrollment.findUnique({
    where: { id: enrollment.id },
    include: {
      stepLogs: { orderBy: { createdAt: "asc" } },
      deliveries: { orderBy: { createdAt: "asc" } },
    },
  });
}

export async function advanceTestEnrollmentNow(
  journeyId: string,
  enrollmentId: string,
) {
  const enrollment = await db.journeyEnrollment.findFirst({
    where: { id: enrollmentId, journeyId },
  });
  if (!enrollment) throw new AppError("Enrollment not found.", 404);
  if (!enrollment.isTest) {
    throw new AppError(
      "Only test enrollments can skip wait timers manually.",
      409,
    );
  }
  if (enrollment.status !== "active") {
    throw new AppError("This test enrollment is no longer active.", 409);
  }
  await processEnrollment(enrollment.id, { forceAdvanceWait: true });
  return db.journeyEnrollment.findUnique({
    where: { id: enrollment.id },
    include: {
      stepLogs: { orderBy: { createdAt: "asc" } },
      deliveries: { orderBy: { createdAt: "asc" } },
    },
  });
}

export async function exitEnrollmentManually(
  journeyId: string,
  enrollmentId: string,
) {
  const enrollment = await db.journeyEnrollment.findFirst({
    where: { id: enrollmentId, journeyId },
  });
  if (!enrollment) throw new AppError("Enrollment not found.", 404);
  if (enrollment.status !== "active") return enrollment;

  await db.$transaction([
    db.journeyEnrollment.update({
      where: { id: enrollment.id },
      data: {
        status: "exited",
        exitReason: "Exited manually by staff",
        completedAt: new Date(),
        leaseUntil: null,
      },
    }),
    db.journeyStepLog.create({
      data: {
        journeyId,
        versionId: enrollment.versionId,
        enrollmentId: enrollment.id,
        stepId: enrollment.currentStepId ?? "__exit__",
        stepType: "manual_exit",
        outcome: "exited",
        detail: "Exited manually by staff",
      },
    }),
  ]);
  return db.journeyEnrollment.findUnique({ where: { id: enrollment.id } });
}

export async function listJourneyEnrollments(
  journeyId: string,
  options: {
    status?: string;
    search?: string;
    includeTest?: boolean;
    page?: number;
  } = {},
) {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = 50;
  const where: Prisma.JourneyEnrollmentWhereInput = {
    journeyId,
    ...(options.includeTest ? {} : { isTest: false }),
    ...(options.status && options.status !== "all"
      ? { status: options.status }
      : {}),
    ...(options.search?.trim()
      ? {
          OR: [
            {
              email: {
                contains: options.search.trim().slice(0, 100),
                mode: "insensitive",
              },
            },
            {
              person: {
                OR: [
                  {
                    firstName: {
                      contains: options.search.trim().slice(0, 100),
                      mode: "insensitive",
                    },
                  },
                  {
                    lastName: {
                      contains: options.search.trim().slice(0, 100),
                      mode: "insensitive",
                    },
                  },
                ],
              },
            },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    db.journeyEnrollment.count({ where }),
    db.journeyEnrollment.findMany({
      where,
      orderBy: { enteredAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        person: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            salesforceId: true,
          },
        },
        version: { select: { versionNumber: true } },
        _count: { select: { deliveries: true, stepLogs: true } },
      },
    }),
  ]);

  return { total, page, pageSize, rows };
}

export async function getJourneyEnrollmentDetail(
  journeyId: string,
  enrollmentId: string,
) {
  const enrollment = await db.journeyEnrollment.findFirst({
    where: { id: enrollmentId, journeyId },
    include: {
      person: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          salesforceId: true,
          email: true,
        },
      },
      version: { select: { versionNumber: true, steps: true } },
      stepLogs: { orderBy: { createdAt: "asc" } },
      deliveries: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!enrollment) throw new AppError("Enrollment not found.", 404);
  return enrollment;
}

export async function getJourneyResults(journeyId: string, versionId?: string) {
  const journey = await db.journey.findUnique({
    where: { id: journeyId },
    include: {
      versions: {
        orderBy: { versionNumber: "desc" },
        include: {
          emails: {
            select: { id: true, stepId: true, name: true, subject: true },
          },
        },
      },
    },
  });
  if (!journey) throw new AppError("Journey not found.", 404);

  const version =
    (versionId ? journey.versions.find((v) => v.id === versionId) : null) ??
    journey.versions.find((v) => v.id === journey.activeVersionId) ??
    journey.versions[0] ??
    null;

  if (!version) return { summary: null, steps: [] };

  const [summaryRows, stepMetrics] = await Promise.all([
    db.$queryRaw<
      {
        total: bigint;
        active: bigint;
        completed: bigint;
        exited: bigint;
        failed: bigint;
        goals: bigint;
      }[]
    >(Prisma.sql`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status = 'active') AS active,
        COUNT(*) FILTER (WHERE status = 'completed') AS completed,
        COUNT(*) FILTER (WHERE status = 'exited') AS exited,
        COUNT(*) FILTER (WHERE status = 'failed') AS failed,
        COUNT(*) FILTER (WHERE "goalAchievedAt" IS NOT NULL) AS goals
      FROM "forcemultiplier"."JourneyEnrollment"
      WHERE "journeyId" = ${journeyId}
        AND "versionId" = ${version.id}
        AND NOT "isTest"
    `),
    getStepMetrics(journeyId, version.id),
  ]);

  const s = summaryRows[0];
  const steps = journeyStepSchema.array().parse(version.steps);
  const emailsByStep = new Map(version.emails.map((e) => [e.stepId, e]));

  const emailSteps = steps
    .filter(
      (step): step is Extract<JourneyStep, { type: "send_email" }> =>
        step.type === "send_email",
    )
    .map((step) => {
      const m = stepMetrics[step.id] ?? {
        waiting: 0,
        sent: 0,
        delivered: 0,
        bounced: 0,
        unsubscribed: 0,
        opened: 0,
        proxyOpened: 0,
        clicked: 0,
        skipped: 0,
        exited: 0,
        failed: 0,
      };
      const basis = m.delivered > 0 ? m.delivered : m.sent;
      return {
        stepId: step.id,
        label: step.label,
        subject: emailsByStep.get(step.id)?.subject ?? "",
        ...m,
        openRate: basis > 0 ? Math.round((m.opened / basis) * 1000) / 10 : 0,
        clickRate: basis > 0 ? Math.round((m.clicked / basis) * 1000) / 10 : 0,
      };
    });

  return {
    versionId: version.id,
    versionNumber: version.versionNumber,
    summary: {
      totalEntered: Number(s?.total ?? 0),
      active: Number(s?.active ?? 0),
      completed: Number(s?.completed ?? 0),
      exited: Number(s?.exited ?? 0),
      failed: Number(s?.failed ?? 0),
      goals: Number(s?.goals ?? 0),
    },
    steps: emailSteps,
  };
}

export async function journeyBuilderOptions() {
  const [
    audiences,
    funraisinEvents,
    sentCampaigns,
    preferenceCategories,
    footers,
    templates,
    mirrorSync,
    settings,
    mailgun,
  ] = await Promise.all([
    db.audience.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, sourceType: true },
    }),
    db.funraisinEvent.findMany({
      orderBy: [{ eventDate: "desc" }, { name: "asc" }],
      take: 200,
      select: { id: true, name: true, eventDate: true },
    }),
    db.campaign.findMany({
      where: { send: { status: { in: ["sent", "sending"] } } },
      orderBy: { updatedAt: "desc" },
      take: 100,
      select: { id: true, name: true, subject: true, updatedAt: true },
    }),
    db.preferenceCategory.findMany({
      orderBy: { title: "asc" },
      select: { id: true, title: true },
    }),
    db.emailFooter.findMany({
      orderBy: { updatedAt: "desc" },
      select: { id: true, name: true, isDefault: true },
    }),
    db.emailTemplate.findMany({
      orderBy: { updatedAt: "desc" },
      select: { id: true, name: true },
    }),
    db.contactMirrorSync.findUnique({
      where: { id: "salesforce" },
      select: { fields: true, enabled: true, lastCompletedAt: true },
    }),
    db.workspaceSettings.findUnique({
      where: { id: "workspace" },
      select: { timeZone: true },
    }),
    mailgunStatus().catch(() => ({ configured: false, domains: [] })),
  ]);

  const mirrorFields = Array.isArray(mirrorSync?.fields)
    ? (mirrorSync.fields as string[])
    : [];

  return {
    audiences,
    funraisinEvents,
    sentCampaigns,
    preferenceCategories,
    footers,
    templates,
    mirrorFields: [
      "FirstName",
      "LastName",
      "Email",
      "HasOptedOutOfEmail",
      ...mirrorFields,
    ],
    mirrorReady: Boolean(mirrorSync?.lastCompletedAt),
    timeZone: settings?.timeZone || defaultTimeZone,
    mailgunDomains: mailgun.domains.filter(
      (d) => d.status === "verified" && d.sending,
    ),
    blueprints: JOURNEY_BLUEPRINTS.map((b) => ({
      id: b.id,
      name: b.name,
      description: b.description,
    })),
  };
}
