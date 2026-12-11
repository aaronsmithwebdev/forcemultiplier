import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { normalizedEmail } from "./email";
import { AppError } from "./errors";
import { appUrl, decrypt, encrypt } from "./security";
import { attributeCampaignUnsubscribe } from "./mailgun-webhooks";

export function preferenceUrl(email: string) {
  return `${appUrl()}/manage-email-preferences?token=${encodeURIComponent(encrypt(email))}`;
}

export function oneClickUnsubscribeUrl(email: string, sendId?: string) {
  const params = new URLSearchParams({ token: encrypt(email) });
  if (sendId) params.set("s", sendId);
  return `${appUrl()}/api/email-preferences/one-click?${params.toString()}`;
}

export function preferenceEmail(token: string) {
  if (!token || token.length > 1000)
    throw new AppError("Invalid preference link.", 403);
  try {
    const [version, ...parts] = token.split(".");
    if (
      version !== "v1" ||
      parts.length !== 3 ||
      parts.some(
        (part) =>
          !/^[A-Za-z0-9_-]+$/.test(part) ||
          Buffer.from(part, "base64url").toString("base64url") !== part,
      )
    )
      throw new Error("Invalid token encoding");
    const email = decrypt(token);
    if (email !== normalizedEmail(email)) throw new Error("Invalid email");
    return email;
  } catch {
    throw new AppError("Invalid preference link.", 403);
  }
}

export async function preferenceCategories() {
  return db.preferenceCategory.findMany({ orderBy: { title: "asc" } });
}

export async function savePreferenceCategory(
  id: string | null,
  title: string,
  description: string,
  imageUrl?: string | null,
) {
  try {
    const data = { title, description, imageUrl };
    return id
      ? await db.preferenceCategory.update({ where: { id }, data })
      : await db.preferenceCategory.create({ data });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "P2025") throw new AppError("Category not found.", 404);
    throw error;
  }
}

export async function validatePreferenceCategories(ids: string[]) {
  const unique = [...new Set(ids)];
  if (
    unique.length !== ids.length ||
    (unique.length &&
      (await db.preferenceCategory.count({ where: { id: { in: unique } } })) !==
        unique.length)
  )
    throw new AppError("A preference category is unavailable.", 409);
}

export async function subscriberPreferences(email: string) {
  const [categories, choices, suppression, person, globalChoice] =
    await Promise.all([
      preferenceCategories(),
      db.categoryPreference.findMany({ where: { email } }),
      db.suppression.findUnique({ where: { email } }),
      db.person.findFirst({
        where: { email, mergedIntoId: null, optedOut: true },
        select: { id: true },
      }),
      db.preferenceEvent.findFirst({
        where: { email, source: "subscriber_unsubscribe_all" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
    ]);
  const resubscribed = globalChoice
    ? await db.marketingResubscription.findFirst({
        where: {
          email,
          status: "completed",
          consentAt: { gt: globalChoice.createdAt },
        },
        select: { id: true },
      })
    : null;
  const byCategory = new Map(
    choices.map((choice) => [choice.categoryId, choice]),
  );
  return {
    email,
    globallyUnsubscribed: Boolean(
      person ||
      (globalChoice && !resubscribed) ||
      (suppression &&
        ["global_unsubscribe", "marketing_unsubscribe"].includes(
          suppression.kind,
        )),
    ),
    categories: categories.map((category) => ({
      ...category,
      optedIn: byCategory.get(category.id)?.optedIn ?? false,
      recorded: byCategory.has(category.id),
    })),
  };
}

export type PreferenceSource = "subscriber" | "staff" | "salesforce_staff";

export async function setCategoryPreference(
  email: string,
  categoryId: string,
  optedIn: boolean,
  source: PreferenceSource,
  actorId?: string,
) {
  return setCategoryPreferences(
    email,
    [{ categoryId, optedIn }],
    source,
    actorId,
  );
}

export async function setCategoryPreferences(
  email: string,
  choices: { categoryId: string; optedIn: boolean }[],
  source: PreferenceSource,
  actorId?: string,
) {
  await validatePreferenceCategories(
    choices.map((choice) => choice.categoryId),
  );
  await db.$transaction(async (tx) => {
    for (const { categoryId, optedIn } of choices) {
      const previous = await tx.categoryPreference.findUnique({
        where: { email_categoryId: { email, categoryId } },
      });
      if (previous?.optedIn === optedIn) continue;
      await tx.categoryPreference.upsert({
        where: { email_categoryId: { email, categoryId } },
        create: { email, categoryId, optedIn, source },
        update: { optedIn, source },
      });
      await tx.preferenceEvent.create({
        data: { email, categoryId, optedIn, source, actorId },
      });
    }
  });
  return subscriberPreferences(email);
}

export async function unsubscribeAll(
  email: string,
  sendId?: string | null,
  source: "preference_center" | "one_click_unsubscribe" = "preference_center",
) {
  const now = new Date();
  await db.$transaction(async (tx) => {
    const existing = await tx.suppression.findUnique({
      where: { email },
      select: { kind: true },
    });
    if (!existing) {
      await tx.suppression.create({
        data: { email, source, occurredAt: now },
      });
    } else {
      await tx.suppression.update({
        where: { email },
        data: { revision: { increment: 1 } },
      });
    }
    await tx.suppressionEvent.create({
      data: {
        dedupeKey: `preferences:${randomUUID()}`,
        email,
        direction: "subscriber_to_forcemultiplier",
        source,
        occurredAt: now,
        recordedAt: now,
      },
    });
    await tx.preferenceEvent.create({
      data: { email, source: "subscriber_unsubscribe_all" },
    });
  });
  await attributeCampaignUnsubscribe(email, now, sendId);
  return subscriberPreferences(email);
}

export async function staffPreferences(search = "") {
  const q = search.trim().slice(0, 100);
  const [categories, audiences, contacts, events] = await Promise.all([
    preferenceCategories(),
    db.audience.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        runs: {
          where: { status: "completed" },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true, processed: true },
        },
      },
    }),
    q.length >= 2
      ? db.person.findMany({
          where: {
            mergedIntoId: null,
            email: { not: null },
            OR: [
              { email: { contains: q, mode: "insensitive" } },
              { firstName: { contains: q, mode: "insensitive" } },
              { lastName: { contains: q, mode: "insensitive" } },
            ],
          },
          select: { id: true, email: true, firstName: true, lastName: true },
          take: 20,
          orderBy: { email: "asc" },
        })
      : [],
    db.preferenceEvent.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  return { categories, audiences, contacts, events };
}

async function audienceRun(audienceId: string) {
  const audience = await db.audience.findUnique({
    where: { id: audienceId },
    select: {
      runs: {
        where: { status: "completed" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true },
      },
    },
  });
  if (!audience?.runs[0])
    throw new AppError("Pull this audience before updating preferences.", 409);
  return audience.runs[0].id;
}

function bulkTargets(runId: string, categoryId: string, optedIn: boolean) {
  return Prisma.sql`
    SELECT DISTINCT m."normalizedEmail" AS email
    FROM "forcemultiplier"."AudienceMember" m
    WHERE m."runId"=${runId} AND m."normalizedEmail" IS NOT NULL
      AND ${
        optedIn
          ? Prisma.sql`NOT EXISTS (
        SELECT 1 FROM "forcemultiplier"."Suppression" s
        WHERE s.email=m."normalizedEmail"
      ) AND NOT EXISTS (
        SELECT 1 FROM "forcemultiplier"."Person" p
        WHERE p.email=m."normalizedEmail" AND p."mergedIntoId" IS NULL AND p."optedOut"
      ) AND NOT EXISTS (
        SELECT 1 FROM "forcemultiplier"."CategoryPreference" c
        WHERE c.email=m."normalizedEmail" AND c."categoryId"=${categoryId}
      )`
          : Prisma.sql`NOT EXISTS (
        SELECT 1 FROM "forcemultiplier"."CategoryPreference" c
        WHERE c.email=m."normalizedEmail" AND c."categoryId"=${categoryId} AND NOT c."optedIn"
      )`
      }
  `;
}

export async function previewBulkPreference(
  audienceId: string,
  categoryId: string,
  optedIn: boolean,
) {
  await validatePreferenceCategories([categoryId]);
  const runId = await audienceRun(audienceId);
  const [result] = await db.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT COUNT(*) AS count FROM (${bulkTargets(runId, categoryId, optedIn)}) targets
  `);
  return { count: Number(result?.count ?? 0), runId };
}

export async function applyBulkPreference(
  audienceId: string,
  categoryId: string,
  optedIn: boolean,
  expectedRunId: string,
  actorId: string,
) {
  await validatePreferenceCategories([categoryId]);
  const runId = await audienceRun(audienceId);
  if (runId !== expectedRunId)
    throw new AppError("This audience changed. Preview the update again.", 409);
  const [result] = await db.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    WITH targets AS (${bulkTargets(runId, categoryId, optedIn)}), changed AS (
      INSERT INTO "forcemultiplier"."CategoryPreference" (email, "categoryId", "optedIn", source, "updatedAt")
      SELECT email, ${categoryId}, ${optedIn}, 'bulk', NOW() FROM targets
      ON CONFLICT (email, "categoryId") ${
        optedIn
          ? Prisma.sql`DO NOTHING`
          : Prisma.sql`DO UPDATE SET "optedIn"=FALSE, source='bulk', "updatedAt"=NOW() WHERE "CategoryPreference"."optedIn"`
      }
      RETURNING email
    ), events AS (
      INSERT INTO "forcemultiplier"."PreferenceEvent" (id, email, "categoryId", "optedIn", source, "actorId", "audienceId")
      SELECT gen_random_uuid()::text, email, ${categoryId}, ${optedIn}, 'bulk', ${actorId}, ${audienceId} FROM changed
      RETURNING id
    ) SELECT COUNT(*) AS count FROM events
  `);
  return { changed: Number(result?.count ?? 0) };
}
