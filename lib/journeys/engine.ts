import { Prisma, type Journey, type JourneyVersion } from "@prisma/client";
import { db } from "../db";
import { normalizedEmail } from "../email";
import { publicError, transientError } from "../errors";
import { funraisinFundraisingUrl } from "../funraisin";
import {
  MailgunRateLimitError,
  mailgunStatus,
  type MailgunDomain,
} from "../mailgun";
import { marketingConsentReadiness } from "../consent-readiness";
import { defaultTimeZone } from "../time-zone";
import { checkEmailConsent, dispatchJourneyEmail } from "./channels";
import { contactMirrorRuleSql, evaluateContactMirrorRules } from "./rules";
import {
  EMPTY_QUERY_GROUP,
  journeyExitRulesSchema,
  journeyGoalSchema,
  journeySendWindowSchema,
  journeyStepSchema,
  journeyTriggerSchema,
  type JourneyCondition,
  type JourneyExitRules,
  type JourneyGoal,
  type JourneySendWindow,
  type JourneyStep,
  type JourneyTrigger,
  type ReentryPolicy,
} from "./schema";
import { addDuration, nextAllowedSendTime, resolveWaitUntilDate } from "./time";

const ENGINE_BUDGET_MS = 150_000;
const EVALUATOR_LEASE_MS = 90_000;
const ENROLLMENT_LEASE_MS = 120_000;
const TRIGGER_BATCH_LIMIT = 500;
const CLAIM_BATCH_SIZE = 25;
const MAX_SYNC_STEPS_PER_TICK = 15;
const MAX_DELIVERY_ATTEMPTS = 5;

function parseVersionDefinition(version: JourneyVersion) {
  const trigger = journeyTriggerSchema.parse(version.trigger);
  const steps = journeyStepSchema.array().parse(version.steps);
  const exitRules = journeyExitRulesSchema.parse(version.exitRules ?? {});
  const goal = journeyGoalSchema.parse(version.goal ?? null);
  const sendWindow = journeySendWindowSchema.parse(version.sendWindow ?? null);
  return {
    trigger,
    steps,
    stepMap: new Map(steps.map((s) => [s.id, s])),
    exitRules,
    goal,
    sendWindow,
  };
}

export async function canPersonEnroll(input: {
  journeyId: string;
  personId: string;
  reentryPolicy: ReentryPolicy;
  reentryCooldownDays: number | null;
  isTest?: boolean;
  now?: Date;
}): Promise<boolean> {
  if (input.isTest) return true;
  const now = input.now ?? new Date();
  const previous = await db.journeyEnrollment.findFirst({
    where: {
      journeyId: input.journeyId,
      personId: input.personId,
      isTest: false,
    },
    orderBy: { enteredAt: "desc" },
    select: { id: true, status: true, enteredAt: true, completedAt: true },
  });
  if (!previous) return true;
  if (input.reentryPolicy === "once_ever") return false;
  if (previous.status === "active") return false;
  if (input.reentryPolicy === "once_active") return true;
  const cooldownDays = Math.max(1, input.reentryCooldownDays ?? 30);
  const reference = previous.completedAt ?? previous.enteredAt;
  return now.getTime() - reference.getTime() >= cooldownDays * 86_400_000;
}

export async function enrollPerson(input: {
  journey: Pick<Journey, "id" | "reentryPolicy" | "reentryCooldownDays">;
  version: Pick<JourneyVersion, "id" | "entryStepId">;
  personId: string;
  email: string;
  enrollmentKey: string;
  context?: Record<string, unknown>;
  isTest?: boolean;
  now?: Date;
}) {
  const email = normalizedEmail(input.email);
  if (!email || !input.version.entryStepId) return null;

  const allowed = await canPersonEnroll({
    journeyId: input.journey.id,
    personId: input.personId,
    reentryPolicy: input.journey.reentryPolicy as ReentryPolicy,
    reentryCooldownDays: input.journey.reentryCooldownDays,
    isTest: input.isTest,
    now: input.now,
  });
  if (!allowed) return null;

  try {
    const enrollment = await db.journeyEnrollment.create({
      data: {
        journeyId: input.journey.id,
        versionId: input.version.id,
        personId: input.personId,
        email,
        enrollmentKey: input.enrollmentKey,
        status: "active",
        currentStepId: input.version.entryStepId,
        nextRunAt: input.now ?? new Date(),
        context: (input.context ?? {}) as Prisma.InputJsonValue,
        isTest: Boolean(input.isTest),
      },
    });
    await db.journeyStepLog.create({
      data: {
        journeyId: input.journey.id,
        versionId: input.version.id,
        enrollmentId: enrollment.id,
        stepId: "__trigger__",
        stepType: "trigger",
        outcome: "entered",
        detail: input.isTest ? "Test enrollment" : "Matched entry trigger",
      },
    });
    return enrollment;
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return null;
    }
    throw error;
  }
}

type TriggerCandidate = {
  personId: string;
  email: string;
  enrollmentKey: string;
  context: Record<string, unknown>;
};

async function findTriggerCandidates(
  journey: Journey,
  version: JourneyVersion,
  trigger: JourneyTrigger,
): Promise<{ candidates: TriggerCandidate[]; markComplete?: boolean }> {
  if (trigger.type === "manual") return { candidates: [] };

  const since =
    journey.lastEvaluatedAt ?? version.publishedAt ?? version.createdAt;

  if (trigger.type === "audience") {
    if (!trigger.audienceId) return { candidates: [] };
    if (trigger.mode === "once" && journey.lastEvaluatedAt) {
      return { candidates: [] };
    }
    const latestRun = await db.pullRun.findFirst({
      where: { audienceId: trigger.audienceId, status: "completed" },
      orderBy: { finishedAt: "desc" },
      select: { id: true },
    });
    if (!latestRun) return { candidates: [] };

    const rows = await db.$queryRaw<
      {
        personId: string;
        email: string;
        data: Prisma.JsonValue;
      }[]
    >(Prisma.sql`
      SELECT DISTINCT ON (p.id)
        p.id AS "personId",
        m."normalizedEmail" AS email,
        m.data
      FROM "forcemultiplier"."AudienceMember" m
      JOIN "forcemultiplier"."Person" original ON original.id = m."personId"
      JOIN "forcemultiplier"."Person" p ON p.id = COALESCE(original."mergedIntoId", original.id)
      WHERE m."runId" = ${latestRun.id}
        AND m."normalizedEmail" IS NOT NULL
        AND NOT p.unavailable
        AND NOT EXISTS (
          SELECT 1 FROM "forcemultiplier"."JourneyEnrollment" e
          WHERE e."journeyId" = ${journey.id}
            AND e."personId" = p.id
            AND NOT e."isTest"
            AND (${journey.reentryPolicy === "once_ever"} OR e.status = 'active')
        )
      ORDER BY p.id
      LIMIT ${TRIGGER_BATCH_LIMIT}
    `);

    const cycle =
      journey.reentryPolicy === "once_ever"
        ? "once"
        : new Date().toISOString().slice(0, 10);
    return {
      candidates: rows.map((row) => ({
        personId: row.personId,
        email: row.email,
        enrollmentKey: `aud:${trigger.audienceId}:${row.personId}:${cycle}`,
        context:
          row.data && typeof row.data === "object"
            ? (row.data as Record<string, unknown>)
            : {},
      })),
      markComplete:
        trigger.mode === "once" && rows.length < TRIGGER_BATCH_LIMIT,
    };
  }

  if (trigger.type === "contact_mirror_rule") {
    const ruleSql = contactMirrorRuleSql(trigger.rules, "c");
    if (!ruleSql) return { candidates: [] };
    const timeGuard = trigger.enrollExisting
      ? Prisma.empty
      : Prisma.sql`AND c."observedAt" >= ${since}`;

    const rows = await db.$queryRaw<
      {
        personId: string;
        email: string;
        firstName: string | null;
        lastName: string | null;
        extraFields: Prisma.JsonValue;
      }[]
    >(Prisma.sql`
      SELECT
        p.id AS "personId",
        c."normalizedEmail" AS email,
        c."firstName",
        c."lastName",
        c."extraFields"
      FROM "forcemultiplier"."ContactMirror" c
      JOIN "forcemultiplier"."Person" p
        ON p."orgId" = c."orgId"
        AND p."salesforceId" = c."salesforceId"
        AND p."mergedIntoId" IS NULL
      WHERE c."orgId" = ${journey.orgId}
        AND c."deletedAt" IS NULL
        AND c."normalizedEmail" IS NOT NULL
        AND NOT p.unavailable
        AND ${ruleSql}
        ${timeGuard}
        AND NOT EXISTS (
          SELECT 1 FROM "forcemultiplier"."JourneyEnrollment" e
          WHERE e."journeyId" = ${journey.id}
            AND e."personId" = p.id
            AND NOT e."isTest"
            AND (${journey.reentryPolicy === "once_ever"} OR e.status = 'active')
        )
      ORDER BY c."observedAt" ASC, p.id ASC
      LIMIT ${TRIGGER_BATCH_LIMIT}
    `);

    const cycle =
      journey.reentryPolicy === "once_ever"
        ? "once"
        : new Date().toISOString().slice(0, 10);
    return {
      candidates: rows.map((row) => ({
        personId: row.personId,
        email: row.email,
        enrollmentKey: `mirror:${row.personId}:${cycle}`,
        context: {
          ...(row.extraFields && typeof row.extraFields === "object"
            ? (row.extraFields as Record<string, unknown>)
            : {}),
        },
      })),
    };
  }

  if (trigger.type === "funraisin_registration") {
    const sync = await db.funraisinSync.findUnique({
      where: { id: "default" },
      select: { baseUrl: true },
    });
    const eventFilter = trigger.eventIds.length
      ? Prisma.sql`AND r."eventId" IN (${Prisma.join(trigger.eventIds)})`
      : Prisma.empty;
    const paidFilter = trigger.paidOnly
      ? Prisma.sql`AND r."isPaid"`
      : Prisma.empty;
    // For enrollExisting=false, use Person.createdAt / publishedAt watermark on first evaluation:
    // FunraisinRegistration lacks a createdAt column, so we only enroll registrations not yet enrolled
    // when enrollExisting is true, OR registrations for people created/updated after publishedAt,
    // and record existing registration keys on baseline if needed.
    const rows = await db.$queryRaw<
      {
        historyId: string;
        personId: string;
        email: string;
        eventName: string;
        eventKey: string | null;
        eventDate: Date | null;
        username: string | null;
        dateOfBirth: Date | null;
      }[]
    >(Prisma.sql`
      SELECT
        r."historyId",
        p.id AS "personId",
        COALESCE(LOWER(TRIM(fp.email)), p.email) AS email,
        e.name AS "eventName",
        e."eventKey",
        e."eventDate",
        fp.username,
        fp."dateOfBirth"
      FROM "forcemultiplier"."FunraisinRegistration" r
      JOIN "forcemultiplier"."FunraisinParticipant" fp ON fp."memberId" = r."memberId"
      JOIN "forcemultiplier"."FunraisinEvent" e ON e.id = r."eventId"
      JOIN "forcemultiplier"."Person" original ON original.id = fp."personId"
      JOIN "forcemultiplier"."Person" p ON p.id = COALESCE(original."mergedIntoId", original.id)
      WHERE r.active AND NOT r.archived
        AND COALESCE(LOWER(TRIM(fp.email)), p.email) IS NOT NULL
        AND NOT p.unavailable
        ${paidFilter}
        ${eventFilter}
        ${
          trigger.enrollExisting
            ? Prisma.empty
            : Prisma.sql`AND p."updatedAt" >= ${since}`
        }
        AND NOT EXISTS (
          SELECT 1 FROM "forcemultiplier"."JourneyEnrollment" je
          WHERE je."journeyId" = ${journey.id}
            AND je."enrollmentKey" = ('reg:' || r."historyId")
        )
      ORDER BY r."historyId" ASC
      LIMIT ${TRIGGER_BATCH_LIMIT}
    `);

    return {
      candidates: rows.map((row) => ({
        personId: row.personId,
        email: row.email,
        enrollmentKey: `reg:${row.historyId}`,
        context: {
          FunraisinEventName: row.eventName,
          FunraisinEventKey: row.eventKey ?? "",
          FunraisinUsername: row.username ?? "",
          FunraisinFundraisingUrl: funraisinFundraisingUrl(
            sync?.baseUrl ?? null,
            row.username,
            row.eventKey,
          ),
          FunraisinDateOfBirth:
            row.dateOfBirth?.toISOString().slice(0, 10) ?? "",
          eventDate: row.eventDate?.toISOString().slice(0, 10) ?? "",
          FunraisinEventDate: row.eventDate?.toISOString().slice(0, 10) ?? "",
        },
      })),
    };
  }

  if (trigger.type === "funraisin_donation") {
    const eventFilter = trigger.eventIds.length
      ? Prisma.sql`AND d."eventId" IN (${Prisma.join(trigger.eventIds)})`
      : Prisma.empty;
    const minFilter =
      trigger.minAmount != null
        ? Prisma.sql`AND (d.amount - COALESCE(d."refundAmount", 0)) >= ${trigger.minAmount}`
        : Prisma.empty;
    const maxFilter =
      trigger.maxAmount != null
        ? Prisma.sql`AND (d.amount - COALESCE(d."refundAmount", 0)) <= ${trigger.maxAmount}`
        : Prisma.empty;
    const timeFilter = trigger.enrollExisting
      ? Prisma.empty
      : Prisma.sql`AND d."donatedAt" >= ${since}`;

    const rows = await db.$queryRaw<
      {
        donationId: string;
        personId: string;
        email: string;
        amount: string;
        donatedAt: Date | null;
        eventName: string | null;
        eventDate: Date | null;
        targetName: string | null;
      }[]
    >(Prisma.sql`
      SELECT
        d."donationId",
        p.id AS "personId",
        COALESCE(LOWER(TRIM(d.email)), p.email) AS email,
        (d.amount - COALESCE(d."refundAmount", 0))::text AS amount,
        d."donatedAt",
        e.name AS "eventName",
        e."eventDate",
        COALESCE(fp.name, ft.name, e.name) AS "targetName"
      FROM "forcemultiplier"."FunraisinDonation" d
      JOIN "forcemultiplier"."Person" original ON original.id = d."personId"
      JOIN "forcemultiplier"."Person" p ON p.id = COALESCE(original."mergedIntoId", original.id)
      LEFT JOIN "forcemultiplier"."FunraisinEvent" e ON e.id = d."eventId"
      LEFT JOIN "forcemultiplier"."FunraisinParticipant" fp ON fp."memberId" = d."memberId"
      LEFT JOIN "forcemultiplier"."FunraisinTeam" ft ON ft."teamId" = d."teamId" AND ft."eventId" = d."eventId"
      WHERE d.status = 'paid'
        AND d.amount > COALESCE(d."refundAmount", 0)
        AND COALESCE(LOWER(TRIM(d.email)), p.email) IS NOT NULL
        AND NOT p.unavailable
        ${eventFilter}
        ${minFilter}
        ${maxFilter}
        ${timeFilter}
        AND NOT EXISTS (
          SELECT 1 FROM "forcemultiplier"."JourneyEnrollment" je
          WHERE je."journeyId" = ${journey.id}
            AND je."enrollmentKey" = ('don:' || d."donationId")
        )
      ORDER BY d."donatedAt" ASC NULLS LAST, d."donationId" ASC
      LIMIT ${TRIGGER_BATCH_LIMIT}
    `);

    return {
      candidates: rows.map((row) => ({
        personId: row.personId,
        email: row.email,
        enrollmentKey: `don:${row.donationId}`,
        context: {
          FunraisinEventName: row.eventName ?? "",
          FunraisinDonationTotal: row.amount,
          FunraisinDonationCount: 1,
          FunraisinLastDonatedAt:
            row.donatedAt?.toISOString().slice(0, 10) ?? "",
          FunraisinLastDonatedToName: row.targetName ?? "",
          eventDate: row.eventDate?.toISOString().slice(0, 10) ?? "",
          FunraisinEventDate: row.eventDate?.toISOString().slice(0, 10) ?? "",
        },
      })),
    };
  }

  if (trigger.type === "campaign_engagement") {
    if (!trigger.campaignId) return { candidates: [] };
    const send = await db.campaignSend.findUnique({
      where: { campaignId: trigger.campaignId },
      select: { id: true },
    });
    if (!send) return { candidates: [] };

    const timeFilter = trigger.enrollExisting
      ? Prisma.empty
      : trigger.event === "clicked"
        ? Prisma.sql`AND r."clickedAt" >= ${since}`
        : trigger.includeAppleMpp
          ? Prisma.sql`AND COALESCE(r."openedAt", r."proxyOpenedAt") >= ${since}`
          : Prisma.sql`AND r."openedAt" >= ${since}`;

    const engagementFilter =
      trigger.event === "clicked"
        ? trigger.linkUrl?.trim()
          ? Prisma.sql`AND EXISTS (
              SELECT 1 FROM "forcemultiplier"."CampaignTrackingEvent" te
              JOIN "forcemultiplier"."CampaignLink" l ON l.id = te."linkId"
              WHERE te."sendId" = r."sendId"
                AND te.email = r.email
                AND te.kind = 'click'
                AND te.classification = 'human'
                AND l.url ILIKE ${`%${trigger.linkUrl.trim().replace(/[\\%_]/g, "\\$&")}%`} ESCAPE '\\'
            )`
          : Prisma.sql`AND r."clickedAt" IS NOT NULL`
        : trigger.includeAppleMpp
          ? Prisma.sql`AND (r."openedAt" IS NOT NULL OR r."proxyOpenedAt" IS NOT NULL)`
          : Prisma.sql`AND r."openedAt" IS NOT NULL`;

    const rows = await db.$queryRaw<
      {
        personId: string;
        email: string;
        data: Prisma.JsonValue;
      }[]
    >(Prisma.sql`
      SELECT
        p.id AS "personId",
        r.email,
        r.data
      FROM "forcemultiplier"."CampaignRecipient" r
      JOIN "forcemultiplier"."Person" original ON original.id = r."personId"
      JOIN "forcemultiplier"."Person" p ON p.id = COALESCE(original."mergedIntoId", original.id)
      WHERE r."sendId" = ${send.id}
        AND NOT p.unavailable
        ${engagementFilter}
        ${timeFilter}
        AND NOT EXISTS (
          SELECT 1 FROM "forcemultiplier"."JourneyEnrollment" je
          WHERE je."journeyId" = ${journey.id}
            AND je."enrollmentKey" = ('camp:' || ${send.id} || ':' || ${trigger.event} || ':' || p.id)
        )
      ORDER BY r.email ASC
      LIMIT ${TRIGGER_BATCH_LIMIT}
    `);

    return {
      candidates: rows.map((row) => ({
        personId: row.personId,
        email: row.email,
        enrollmentKey: `camp:${send.id}:${trigger.event}:${row.personId}`,
        context:
          row.data && typeof row.data === "object"
            ? (row.data as Record<string, unknown>)
            : {},
      })),
    };
  }

  return { candidates: [] };
}

export async function evaluateJourneyTriggers(journeyId?: string) {
  const now = new Date();
  const journeys = await db.journey.findMany({
    where: {
      ...(journeyId ? { id: journeyId } : {}),
      status: "active",
      activeVersionId: { not: null },
      OR: [{ evaluatorLeaseUntil: null }, { evaluatorLeaseUntil: { lt: now } }],
    },
    orderBy: { lastEvaluatedAt: "asc" },
    take: journeyId ? 1 : 10,
  });

  let enrolledTotal = 0;

  for (const journey of journeys) {
    const lease = new Date(Date.now() + EVALUATOR_LEASE_MS);
    const acquired = await db.journey.updateMany({
      where: {
        id: journey.id,
        status: "active",
        OR: [
          { evaluatorLeaseUntil: null },
          { evaluatorLeaseUntil: { lt: new Date() } },
        ],
      },
      data: { evaluatorLeaseUntil: lease },
    });
    if (!acquired.count) continue;

    try {
      const version = journey.activeVersionId
        ? await db.journeyVersion.findUnique({
            where: { id: journey.activeVersionId },
          })
        : null;
      if (!version || !version.entryStepId) {
        await db.journey.update({
          where: { id: journey.id },
          data: { evaluatorLeaseUntil: null },
        });
        continue;
      }

      const { trigger } = parseVersionDefinition(version);
      const { candidates } = await findTriggerCandidates(
        journey,
        version,
        trigger,
      );

      for (const candidate of candidates) {
        const created = await enrollPerson({
          journey,
          version,
          personId: candidate.personId,
          email: candidate.email,
          enrollmentKey: candidate.enrollmentKey,
          context: candidate.context,
        });
        if (created) enrolledTotal += 1;
      }

      await db.journey.update({
        where: { id: journey.id },
        data: {
          lastEvaluatedAt: new Date(),
          evaluatorLeaseUntil: null,
          lastError: null,
        },
      });
    } catch (error) {
      await db.journey.update({
        where: { id: journey.id },
        data: {
          evaluatorLeaseUntil: null,
          lastError: publicError(error).error.slice(0, 400),
        },
      });
    }
  }

  return { evaluated: journeys.length, enrolled: enrolledTotal };
}

async function personInAudience(
  personId: string,
  email: string,
  audienceId: string,
): Promise<boolean> {
  const latestRun = await db.pullRun.findFirst({
    where: { audienceId, status: "completed" },
    orderBy: { finishedAt: "desc" },
    select: { id: true },
  });
  if (!latestRun) return false;
  const hit = await db.audienceMember.findFirst({
    where: {
      runId: latestRun.id,
      OR: [{ personId }, { normalizedEmail: email.toLowerCase() }],
    },
    select: { personId: true },
  });
  return Boolean(hit);
}

async function personMadeFunraisinDonation(input: {
  personId: string;
  since: Date;
  eventIds: string[];
  minAmount?: number | null;
}): Promise<boolean> {
  const eventFilter = input.eventIds.length
    ? Prisma.sql`AND d."eventId" IN (${Prisma.join(input.eventIds)})`
    : Prisma.empty;
  const minFilter =
    input.minAmount != null
      ? Prisma.sql`AND (d.amount - COALESCE(d."refundAmount", 0)) >= ${input.minAmount}`
      : Prisma.empty;

  const [row] = await db.$queryRaw<{ exists: boolean }[]>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1
      FROM "forcemultiplier"."FunraisinDonation" d
      JOIN "forcemultiplier"."Person" original ON original.id = d."personId"
      WHERE COALESCE(original."mergedIntoId", original.id) = ${input.personId}
        AND d.status = 'paid'
        AND d.amount > COALESCE(d."refundAmount", 0)
        AND d."donatedAt" >= ${input.since}
        ${eventFilter}
        ${minFilter}
    ) AS exists
  `);
  return Boolean(row?.exists);
}

async function evaluateGoal(input: {
  goal: JourneyGoal;
  enrollmentId: string;
  personId: string;
  email: string;
  enteredAt: Date;
}): Promise<boolean> {
  if (!input.goal) return false;
  if (input.goal.type === "audience_member") {
    return personInAudience(input.personId, input.email, input.goal.audienceId);
  }
  if (input.goal.type === "funraisin_donation") {
    return personMadeFunraisinDonation({
      personId: input.personId,
      since: input.enteredAt,
      eventIds: input.goal.eventIds,
      minAmount: input.goal.minAmount,
    });
  }
  if (input.goal.type === "email_click") {
    const click = await db.journeyDelivery.findFirst({
      where: {
        enrollmentId: input.enrollmentId,
        ...(input.goal.stepId ? { stepId: input.goal.stepId } : {}),
        clickedAt: { not: null },
      },
      select: { id: true },
    });
    return Boolean(click);
  }
  return false;
}

async function evaluateExitRules(input: {
  exitRules: JourneyExitRules;
  orgId: string;
  personId: string;
  salesforceId: string | null;
  email: string;
  enteredAt: Date;
}): Promise<string | null> {
  const { exitRules } = input;
  if (exitRules.exitAudienceIds.length) {
    for (const audienceId of exitRules.exitAudienceIds) {
      if (await personInAudience(input.personId, input.email, audienceId)) {
        return "Matched exit audience";
      }
    }
  }
  if (exitRules.exitOnFunraisinDonation?.enabled) {
    const donated = await personMadeFunraisinDonation({
      personId: input.personId,
      since: input.enteredAt,
      eventIds: exitRules.exitOnFunraisinDonation.eventIds,
      minAmount: exitRules.exitOnFunraisinDonation.minAmount,
    });
    if (donated) return "Made Funraisin donation";
  }
  if (exitRules.contactRules?.items?.length && input.salesforceId) {
    const mirror = await db.contactMirror.findUnique({
      where: {
        orgId_salesforceId: {
          orgId: input.orgId,
          salesforceId: input.salesforceId,
        },
      },
    });
    if (
      mirror &&
      !mirror.deletedAt &&
      evaluateContactMirrorRules(
        {
          email: mirror.email,
          normalizedEmail: mirror.normalizedEmail,
          firstName: mirror.firstName,
          lastName: mirror.lastName,
          optedOut: mirror.optedOut,
          extraFields: (mirror.extraFields ?? {}) as Record<string, unknown>,
        },
        exitRules.contactRules,
      )
    ) {
      return "Matched Contact field exit rule";
    }
  }
  return null;
}

async function evaluateCondition(input: {
  condition: JourneyCondition;
  enrollmentId: string;
  orgId: string;
  personId: string;
  salesforceId: string | null;
  email: string;
}): Promise<boolean> {
  const { condition } = input;
  if (condition.kind === "prior_email_engagement") {
    const delivery = await db.journeyDelivery.findUnique({
      where: {
        enrollmentId_stepId: {
          enrollmentId: input.enrollmentId,
          stepId: condition.stepId,
        },
      },
      select: { openedAt: true, proxyOpenedAt: true, clickedAt: true },
    });
    if (!delivery) return false;
    if (condition.event === "clicked") return Boolean(delivery.clickedAt);
    return Boolean(
      delivery.openedAt ||
      (condition.includeAppleMpp && delivery.proxyOpenedAt),
    );
  }
  if (condition.kind === "audience_member") {
    const member = await personInAudience(
      input.personId,
      input.email,
      condition.audienceId,
    );
    return condition.inAudience ? member : !member;
  }
  if (condition.kind === "preference_category") {
    const pref = await db.categoryPreference.findUnique({
      where: {
        email_categoryId: {
          email: input.email.toLowerCase(),
          categoryId: condition.categoryId,
        },
      },
      select: { optedIn: true },
    });
    const isOptedIn = pref ? pref.optedIn : true;
    return condition.optedIn ? isOptedIn : !isOptedIn;
  }
  if (condition.kind === "contact_mirror_rule") {
    if (!condition.rules.items.length || !input.salesforceId) return false;
    const mirror = await db.contactMirror.findUnique({
      where: {
        orgId_salesforceId: {
          orgId: input.orgId,
          salesforceId: input.salesforceId,
        },
      },
    });
    if (!mirror || mirror.deletedAt) return false;
    return evaluateContactMirrorRules(
      {
        email: mirror.email,
        normalizedEmail: mirror.normalizedEmail,
        firstName: mirror.firstName,
        lastName: mirror.lastName,
        optedOut: mirror.optedOut,
        extraFields: (mirror.extraFields ?? {}) as Record<string, unknown>,
      },
      condition.rules,
    );
  }
  return false;
}

export async function processEnrollment(
  enrollmentId: string,
  options: {
    forceAdvanceWait?: boolean;
    domains?: readonly MailgunDomain[];
    workspaceTimeZone?: string;
  } = {},
) {
  const enrollment = await db.journeyEnrollment.findUnique({
    where: { id: enrollmentId },
    include: {
      journey: true,
      version: {
        include: {
          emails: { include: { footer: { select: { content: true } } } },
        },
      },
      person: true,
    },
  });
  if (!enrollment || enrollment.status !== "active") return null;

  const { journey, version } = enrollment;

  // Pause holds active enrollments without losing their place.
  if (journey.status === "paused" && !enrollment.isTest) {
    await db.journeyEnrollment.update({
      where: { id: enrollment.id },
      data: {
        nextRunAt: new Date(Date.now() + 5 * 60_000),
        leaseUntil: null,
      },
    });
    return { status: "paused" };
  }

  if (journey.status === "archived" && !enrollment.isTest) {
    await db.journeyEnrollment.update({
      where: { id: enrollment.id },
      data: {
        status: "canceled",
        exitReason: "Journey archived",
        completedAt: new Date(),
        leaseUntil: null,
      },
    });
    return { status: "canceled" };
  }

  // Follow merged Person pointer if contact was linked after entry.
  const person = enrollment.person.mergedIntoId
    ? ((await db.person.findUnique({
        where: { id: enrollment.person.mergedIntoId },
      })) ?? enrollment.person)
    : enrollment.person;
  const activeEmail = normalizedEmail(person.email) ?? enrollment.email;

  const { stepMap, exitRules, goal, sendWindow } =
    parseVersionDefinition(version);
  const emailsByStep = new Map(version.emails.map((e) => [e.stepId, e]));
  const fallbackTz = options.workspaceTimeZone ?? defaultTimeZone;

  let currentStepId = enrollment.currentStepId;
  const context: Record<string, unknown> =
    enrollment.context && typeof enrollment.context === "object"
      ? { ...(enrollment.context as Record<string, unknown>) }
      : {};
  let goalAchievedAt = enrollment.goalAchievedAt;

  // Track goal achievement if not yet achieved.
  if (goal && !goalAchievedAt) {
    const achieved = await evaluateGoal({
      goal,
      enrollmentId: enrollment.id,
      personId: person.id,
      email: activeEmail,
      enteredAt: enrollment.enteredAt,
    });
    if (achieved) {
      goalAchievedAt = new Date();
      await db.journeyEnrollment.update({
        where: { id: enrollment.id },
        data: { goalAchievedAt },
      });
    }
  }

  // Check global exit rules before executing the next step.
  if (!enrollment.isTest) {
    const exitReason = await evaluateExitRules({
      exitRules,
      orgId: journey.orgId,
      personId: person.id,
      salesforceId: person.salesforceId,
      email: activeEmail,
      enteredAt: enrollment.enteredAt,
    });
    if (exitReason) {
      await db.$transaction([
        db.journeyEnrollment.update({
          where: { id: enrollment.id },
          data: {
            status: "exited",
            exitReason,
            completedAt: new Date(),
            leaseUntil: null,
          },
        }),
        db.journeyStepLog.create({
          data: {
            journeyId: journey.id,
            versionId: version.id,
            enrollmentId: enrollment.id,
            stepId: currentStepId ?? "__exit__",
            stepType: "exit_rule",
            outcome: "exited",
            detail: exitReason,
          },
        }),
      ]);
      return { status: "exited", reason: exitReason };
    }
  }

  let stepsExecuted = 0;

  while (stepsExecuted < MAX_SYNC_STEPS_PER_TICK) {
    stepsExecuted += 1;
    const now = new Date();

    if (!currentStepId) {
      await db.$transaction([
        db.journeyEnrollment.update({
          where: { id: enrollment.id },
          data: {
            status: "completed",
            currentStepId: null,
            completedAt: now,
            leaseUntil: null,
            context: context as Prisma.InputJsonValue,
          },
        }),
        db.journeyStepLog.create({
          data: {
            journeyId: journey.id,
            versionId: version.id,
            enrollmentId: enrollment.id,
            stepId: "__complete__",
            stepType: "complete",
            outcome: "completed",
            detail: "Completed journey",
          },
        }),
      ]);
      return { status: "completed" };
    }

    const step: JourneyStep | undefined = stepMap.get(currentStepId);
    if (!step) {
      await db.journeyEnrollment.update({
        where: { id: enrollment.id },
        data: {
          status: "failed",
          lastError: `Step "${currentStepId}" was not found in version ${version.versionNumber}.`,
          completedAt: now,
          leaseUntil: null,
        },
      });
      return { status: "failed" };
    }

    if (step.type === "exit") {
      const reason = step.reason || "Reached exit step";
      await db.$transaction([
        db.journeyEnrollment.update({
          where: { id: enrollment.id },
          data: {
            status: "completed",
            currentStepId: null,
            exitReason: reason,
            completedAt: now,
            leaseUntil: null,
            context: context as Prisma.InputJsonValue,
          },
        }),
        db.journeyStepLog.create({
          data: {
            journeyId: journey.id,
            versionId: version.id,
            enrollmentId: enrollment.id,
            stepId: step.id,
            stepType: "exit",
            outcome: "completed",
            detail: reason,
          },
        }),
      ]);
      return { status: "completed" };
    }

    if (step.type === "wait_duration" || step.type === "wait_until_date") {
      const waitMap =
        context.__waitUntil && typeof context.__waitUntil === "object"
          ? { ...(context.__waitUntil as Record<string, string>) }
          : {};
      const existingIso = waitMap[step.id];

      if (!existingIso) {
        let target: Date;
        if (step.type === "wait_duration") {
          const raw = addDuration(now, step.amount, step.unit);
          target =
            step.respectSendWindow && sendWindow?.enabled && !enrollment.isTest
              ? nextAllowedSendTime(raw, sendWindow)
              : raw;
        } else {
          target = resolveWaitUntilDate(step, context, fallbackTz, now);
          if (sendWindow?.enabled && !enrollment.isTest) {
            target = nextAllowedSendTime(target, sendWindow);
          }
        }

        if (!options.forceAdvanceWait && target.getTime() > now.getTime()) {
          waitMap[step.id] = target.toISOString();
          context.__waitUntil = waitMap;
          await db.$transaction([
            db.journeyEnrollment.update({
              where: { id: enrollment.id },
              data: {
                currentStepId: step.id,
                nextRunAt: target,
                leaseUntil: null,
                context: context as Prisma.InputJsonValue,
              },
            }),
            db.journeyStepLog.create({
              data: {
                journeyId: journey.id,
                versionId: version.id,
                enrollmentId: enrollment.id,
                stepId: step.id,
                stepType: step.type,
                outcome: "waited",
                detail: `Waiting until ${target.toISOString()}`,
              },
            }),
          ]);
          return { status: "waiting", nextRunAt: target };
        }
      } else {
        const target = new Date(existingIso);
        if (!options.forceAdvanceWait && target.getTime() > now.getTime()) {
          await db.journeyEnrollment.update({
            where: { id: enrollment.id },
            data: {
              nextRunAt: target,
              leaseUntil: null,
            },
          });
          return { status: "waiting", nextRunAt: target };
        }
      }

      delete waitMap[step.id];
      context.__waitUntil = waitMap;
      currentStepId = step.nextStepId;
      continue;
    }

    if (step.type === "condition_split") {
      const matched = await evaluateCondition({
        condition: step.condition,
        enrollmentId: enrollment.id,
        orgId: journey.orgId,
        personId: person.id,
        salesforceId: person.salesforceId,
        email: activeEmail,
      });
      await db.journeyStepLog.create({
        data: {
          journeyId: journey.id,
          versionId: version.id,
          enrollmentId: enrollment.id,
          stepId: step.id,
          stepType: "condition_split",
          outcome: matched ? "branched_yes" : "branched_no",
          detail: matched ? "Took Yes branch" : "Took No branch",
        },
      });
      currentStepId = matched ? step.yesStepId : step.noStepId;
      continue;
    }

    if (step.type === "send_email") {
      const emailConfig = emailsByStep.get(step.id);
      if (!emailConfig) {
        await db.journeyEnrollment.update({
          where: { id: enrollment.id },
          data: {
            status: "failed",
            lastError: `Email configuration missing for step "${step.label}".`,
            completedAt: now,
            leaseUntil: null,
          },
        });
        return { status: "failed" };
      }

      // Enforce send window / quiet hours right before dispatching.
      if (
        sendWindow?.enabled &&
        !enrollment.isTest &&
        !options.forceAdvanceWait
      ) {
        const nextAllowed = nextAllowedSendTime(now, sendWindow);
        if (nextAllowed.getTime() > now.getTime()) {
          await db.journeyEnrollment.update({
            where: { id: enrollment.id },
            data: {
              currentStepId: step.id,
              nextRunAt: nextAllowed,
              leaseUntil: null,
              context: context as Prisma.InputJsonValue,
            },
          });
          return { status: "waiting", nextRunAt: nextAllowed };
        }
      }

      // Enforce workspace consent readiness for marketing sends (bypassed for test enrollments).
      if (!emailConfig.serviceNotice && !enrollment.isTest) {
        const readiness = await marketingConsentReadiness([]);
        if (!readiness.ready) {
          await db.journeyEnrollment.update({
            where: { id: enrollment.id },
            data: {
              currentStepId: step.id,
              nextRunAt: new Date(now.getTime() + 5 * 60_000),
              lastError: `Waiting for consent readiness: ${readiness.reason}`,
              leaseUntil: null,
            },
          });
          return { status: "waiting_consent" };
        }
      }

      // Live just-in-time suppression & preference check (bypassed only for test enrollments).
      if (!enrollment.isTest) {
        const consent = await checkEmailConsent({
          personId: person.id,
          email: activeEmail,
          serviceNotice: emailConfig.serviceNotice,
          preferenceCategoryId: emailConfig.preferenceCategoryId,
          preferenceExclusionIds: emailConfig.preferenceExclusionIds,
        });
        if (!consent.allowed) {
          if (consent.exitJourney && exitRules.exitOnUnsubscribe) {
            await db.$transaction([
              db.journeyEnrollment.update({
                where: { id: enrollment.id },
                data: {
                  status: "exited",
                  exitReason: consent.reason,
                  completedAt: now,
                  leaseUntil: null,
                  context: context as Prisma.InputJsonValue,
                },
              }),
              db.journeyStepLog.create({
                data: {
                  journeyId: journey.id,
                  versionId: version.id,
                  enrollmentId: enrollment.id,
                  stepId: step.id,
                  stepType: "send_email",
                  outcome: "exited",
                  detail: consent.reason,
                },
              }),
            ]);
            return { status: "exited", reason: consent.reason };
          }
          await db.journeyStepLog.create({
            data: {
              journeyId: journey.id,
              versionId: version.id,
              enrollmentId: enrollment.id,
              stepId: step.id,
              stepType: "send_email",
              outcome: "skipped",
              detail: consent.reason,
            },
          });
          currentStepId = step.nextStepId;
          continue;
        }
      }

      try {
        await dispatchJourneyEmail({
          journeyId: journey.id,
          versionId: version.id,
          enrollmentId: enrollment.id,
          stepId: step.id,
          person,
          toEmail: activeEmail,
          context,
          emailConfig,
          domains: options.domains,
        });
        await db.journeyStepLog.create({
          data: {
            journeyId: journey.id,
            versionId: version.id,
            enrollmentId: enrollment.id,
            stepId: step.id,
            stepType: "send_email",
            outcome: "sent",
            detail: `Sent "${emailConfig.subject}" to ${activeEmail}`,
          },
        });
        currentStepId = step.nextStepId;
        await db.journeyEnrollment.update({
          where: { id: enrollment.id },
          data: {
            currentStepId,
            email: activeEmail,
            attempts: 0,
            lastError: null,
            context: context as Prisma.InputJsonValue,
          },
        });
        continue;
      } catch (error) {
        const retryable =
          error instanceof MailgunRateLimitError || transientError(error);
        const attempts = enrollment.attempts + 1;
        if (retryable && attempts < MAX_DELIVERY_ATTEMPTS) {
          const backoffMs =
            error instanceof MailgunRateLimitError &&
            error.retryAfterSeconds != null
              ? Math.max(10, Math.min(300, error.retryAfterSeconds)) * 1000
              : Math.min(300_000, attempts * 30_000);
          await db.journeyEnrollment.update({
            where: { id: enrollment.id },
            data: {
              currentStepId: step.id,
              attempts,
              lastError: publicError(error).error.slice(0, 400),
              nextRunAt: new Date(Date.now() + backoffMs),
              leaseUntil: null,
            },
          });
          return { status: "retrying" };
        }
        const message = publicError(error).error.slice(0, 400);
        await db.$transaction([
          db.journeyEnrollment.update({
            where: { id: enrollment.id },
            data: {
              status: "failed",
              lastError: message,
              completedAt: new Date(),
              leaseUntil: null,
            },
          }),
          db.journeyStepLog.create({
            data: {
              journeyId: journey.id,
              versionId: version.id,
              enrollmentId: enrollment.id,
              stepId: step.id,
              stepType: "send_email",
              outcome: "failed",
              detail: message,
            },
          }),
        ]);
        return { status: "failed", error: message };
      }
    }
  }

  // Reached synchronous step cap for this tick; hand off cleanly to next tick.
  await db.journeyEnrollment.update({
    where: { id: enrollment.id },
    data: {
      currentStepId,
      nextRunAt: new Date(),
      leaseUntil: null,
      context: context as Prisma.InputJsonValue,
    },
  });
  return { status: "continued" };
}

async function claimDueEnrollments(limit: number): Promise<string[]> {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + ENROLLMENT_LEASE_MS);
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH due AS (
      SELECT e.id
      FROM "forcemultiplier"."JourneyEnrollment" e
      JOIN "forcemultiplier"."Journey" j ON j.id = e."journeyId"
      WHERE e.status = 'active'
        AND e."nextRunAt" <= ${now}
        AND (e."leaseUntil" IS NULL OR e."leaseUntil" < ${now})
        AND (j.status IN ('active', 'draining') OR e."isTest")
      ORDER BY e."nextRunAt" ASC
      LIMIT ${limit}
      FOR UPDATE OF e SKIP LOCKED
    )
    UPDATE "forcemultiplier"."JourneyEnrollment" target
    SET "leaseUntil" = ${leaseUntil}
    FROM due
    WHERE target.id = due.id
    RETURNING target.id
  `);
  return rows.map((r) => r.id);
}

export async function runJourneysCronStep() {
  const deadline = Date.now() + ENGINE_BUDGET_MS;
  const triggerSummary = await evaluateJourneyTriggers();

  const settings = await db.workspaceSettings.findUnique({
    where: { id: "workspace" },
    select: { timeZone: true },
  });
  const workspaceTimeZone = settings?.timeZone || defaultTimeZone;

  let domains: readonly MailgunDomain[] | undefined;
  try {
    const mg = await mailgunStatus();
    if (mg.configured) domains = mg.domains;
  } catch {
    // Mailgun check will surface cleanly if an email step actually runs.
  }

  let processed = 0;
  let errors = 0;

  while (Date.now() < deadline) {
    const claimed = await claimDueEnrollments(CLAIM_BATCH_SIZE);
    if (!claimed.length) break;

    for (const id of claimed) {
      if (Date.now() >= deadline) break;
      try {
        await processEnrollment(id, { domains, workspaceTimeZone });
        processed += 1;
      } catch (error) {
        errors += 1;
        await db.journeyEnrollment.updateMany({
          where: { id },
          data: {
            leaseUntil: null,
            lastError: publicError(error).error.slice(0, 400),
            nextRunAt: new Date(Date.now() + 60_000),
          },
        });
      }
    }
  }

  return {
    triggers: triggerSummary,
    processed,
    errors,
  };
}
