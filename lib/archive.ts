import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { AppError } from "./errors";
import { connection, providerRequest } from "./providers";
import {
  archiveImageUrl,
  inventoryArchiveEmails,
} from "./archive-image-import";
import { rewriteArchiveImages } from "./archive-images";
import {
  combineImportedParagraphs,
  convertConstantContactMergeTags,
  normalizeImportedTitleColors,
  prepareArchiveForConversion,
} from "./archive-conversion";
import { convertHtmlTemplate } from "@templatical/import-html";
import { getDefaultFooter } from "./email-footers";

const pageSize = 50;
const maxPagesPerStep = 10;
const maxCampaignFetchesPerStep = 5;
const stepBudgetMs = 15000;
const selected = {
  id: true,
  campaignName: true,
  campaignType: true,
  role: true,
  subject: true,
  preheader: true,
  fromName: true,
  fromEmail: true,
  sentAt: true,
  sendCount: true,
  warning: true,
  permalink: true,
  previewText: true,
  createdAt: true,
} as const;

export function archiveNextPath(href: string) {
  const url = new URL(href, "https://api.cc.email");
  if (url.origin !== "https://api.cc.email" || url.pathname !== "/v3/emails")
    throw new AppError(
      "Constant Contact returned an invalid archive cursor.",
      502,
    );
  url.searchParams.set("limit", String(pageSize));
  return url.pathname + url.search;
}

export function completedSends(history: unknown) {
  if (!Array.isArray(history))
    throw new AppError(
      "Constant Contact returned incomplete send history.",
      502,
    );
  return history.filter((run) => run?.send_status === "COMPLETED");
}

export function retryableArchiveError(error: unknown) {
  return error instanceof AppError && error.status === 429;
}

export function parseArchiveTimestamp(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function shouldSkipArchivedCampaign(
  existing: { createdAt: Date }[],
  updatedAt: unknown,
) {
  if (!existing.length) return false;
  const changedAt = parseArchiveTimestamp(updatedAt);
  if (!changedAt) return true;
  const latestArchivedAt = Math.max(
    ...existing.map((row) => row.createdAt.getTime()),
  );
  return changedAt.getTime() <= latestArchivedAt;
}

export function shouldSkipArchivedEmail(
  existing: { sourceHtml: string | null; sourceHash: string | null } | null,
  sourceHash: string | null,
) {
  return Boolean(
    existing?.sourceHtml && (!sourceHash || existing.sourceHash === sourceHash),
  );
}

async function account() {
  const cc = await connection("constant-contact");
  if (!cc.tokens || !cc.externalId)
    throw new AppError(
      "Connect Constant Contact before importing history.",
      409,
    );
  return cc.externalId;
}

export function archiveSearchWhere(accountId: string, search: string) {
  const query = search.trim().slice(0, 100);
  const terms = query ? (query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [query]) : [];
  // ponytail: ILIKE scans this ~3k-item archive; add a full-text index if search slows down.
  const where: Prisma.ArchivedEmailWhereInput = {
    accountId,
    ...(terms.length
      ? {
          AND: terms.map((term) => ({
            OR: ["campaignName", "subject", "previewText"].map((field) => ({
              [field]: { contains: term, mode: "insensitive" },
            })),
          })),
        }
      : {}),
  };
  return where;
}

export async function archiveState(search = "", offset = 0) {
  const importJob = await db.archiveImport.findUnique({
    where: { id: "constant-contact" },
  });
  const where = archiveSearchWhere(importJob?.accountId || "", search);
  const [total, items] = await Promise.all([
    db.archivedEmail.count({ where }),
    db.archivedEmail.findMany({
      where,
      select: selected,
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      skip: Math.max(0, Math.min(offset, 100000)),
      take: 25,
    }),
  ]);
  return {
    importJob,
    total,
    items,
  };
}

export async function startArchiveImport() {
  const accountId = await account();
  const current = await db.archiveImport.findUnique({
    where: { id: "constant-contact" },
  });
  if (current && ["pending", "running"].includes(current.status)) {
    if (current.accountId !== accountId)
      throw new AppError("Another account's archive import is active.", 409);
    return current;
  }
  if (current?.status === "paused" && current.accountId === accountId)
    return db.archiveImport.update({
      where: { id: current.id },
      data: { status: "pending", error: null },
    });
  return db.archiveImport.upsert({
    where: { id: "constant-contact" },
    create: { accountId },
    update: {
      accountId,
      status: "pending",
      cursor: null,
      scanned: 0,
      stored: 0,
      missing: 0,
      leaseUntil: null,
      error: null,
      startedAt: new Date(),
      finishedAt: null,
    },
  });
}

export async function archiveStep() {
  const current = await db.archiveImport.findUnique({
    where: { id: "constant-contact" },
  });
  if (!current || !["pending", "running"].includes(current.status))
    return current;
  const lease = new Date(Date.now() + 90000);
  const acquired = await db.archiveImport.updateMany({
    where: {
      id: current.id,
      status: { in: ["pending", "running"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { status: "running", leaseUntil: lease, error: null },
  });
  if (!acquired.count) return current;
  const call = (path: string) =>
    providerRequest(
      "constant-contact",
      path,
      {},
      { externalId: current.accountId },
    );
  let cursor = current.cursor;
  let scannedDelta = 0;
  let fetchedCampaigns = 0;
  let createdAny = false;
  const updatedEmails: {
    id: string;
    sentAt: Date;
    sourceHtml: string | null;
    previewHtml: string | null;
  }[] = [];
  let completed = false;
  const startedAt = Date.now();
  const syncArchiveImages = async () => {
    if (!createdAny && !updatedEmails.length) return;
    try {
      if (updatedEmails.length) {
        const imageJob = await db.archiveImageImport.findUnique({
          where: { id: "constant-contact" },
        });
        if (imageJob && imageJob.accountId === current.accountId) {
          const eligible = updatedEmails.filter(
            (email) => email.sentAt >= imageJob.cutoff,
          );
          const found = eligible.length
            ? await inventoryArchiveEmails(
                current.accountId,
                imageJob.mediaFolder,
                eligible,
              )
            : 0;
          if (found && imageJob.status === "completed")
            await db.archiveImageImport.updateMany({
              where: {
                id: "constant-contact",
                accountId: current.accountId,
                status: "completed",
              },
              data: { status: "copying" },
            });
        }
      }
      if (createdAny)
        await db.archiveImageImport.updateMany({
          where: {
            id: "constant-contact",
            accountId: current.accountId,
            status: { in: ["copying", "completed"] },
          },
          data: { status: "inventory" },
        });
    } catch {
      // The archive is committed; image inventory can be resumed separately.
    }
  };
  try {
    for (let pageIndex = 0; pageIndex < maxPagesPerStep; pageIndex++) {
      if (
        pageIndex > 0 &&
        (fetchedCampaigns >= maxCampaignFetchesPerStep ||
          Date.now() - startedAt >= stepBudgetMs)
      )
        break;
      const path = cursor
        ? archiveNextPath(cursor)
        : `/v3/emails?limit=${pageSize}`;
      const page = await call(path);
      if (!Array.isArray(page.campaigns))
        throw new AppError(
          "Constant Contact returned an incomplete campaign page.",
          502,
        );
      const next = page._links?.next?.href
        ? archiveNextPath(page._links.next.href)
        : null;
      if (
        (next && (!page.campaigns.length || next === path)) ||
        page.campaigns.length > pageSize
      )
        throw new AppError(
          "Constant Contact campaign pagination did not advance.",
          502,
        );
      for (const campaign of page.campaigns) {
        if (typeof campaign.campaign_id !== "string" || !campaign.campaign_id)
          throw new AppError(
            "Constant Contact returned a campaign without an ID.",
            502,
          );
      }
      const doneCampaignIds: string[] = [
        ...new Set<string>(
          page.campaigns
            .filter(
              (campaign: any) =>
                String(campaign.current_status).toLowerCase() === "done",
            )
            .map((campaign: any) => campaign.campaign_id as string),
        ),
      ];
      const existingByCampaign = new Map<string, { createdAt: Date }[]>();
      if (doneCampaignIds.length) {
        const rows = await db.archivedEmail.findMany({
          where: {
            accountId: current.accountId,
            campaignId: { in: doneCampaignIds },
          },
          select: { campaignId: true, createdAt: true },
        });
        for (const row of rows) {
          const list = existingByCampaign.get(row.campaignId);
          if (list) list.push(row);
          else existingByCampaign.set(row.campaignId, [row]);
        }
      }
      let persistedOnPage = 0;
      let finishedPage = true;
      for (const campaign of page.campaigns) {
        if (String(campaign.current_status).toLowerCase() !== "done") continue;
        if (
          shouldSkipArchivedCampaign(
            existingByCampaign.get(campaign.campaign_id) || [],
            campaign.updated_at,
          )
        )
          continue;
        if (
          persistedOnPage > 0 &&
          (fetchedCampaigns >= maxCampaignFetchesPerStep ||
            Date.now() - startedAt >= stepBudgetMs)
        ) {
          finishedPage = false;
          break;
        }
        fetchedCampaigns++;
        const changedAt = parseArchiveTimestamp(campaign.updated_at);
        const syncedAt = changedAt
          ? new Date(Math.max(Date.now(), changedAt.getTime()))
          : new Date();
        const detail = await call(
          `/v3/emails/${encodeURIComponent(campaign.campaign_id)}`,
        );
        if (!Array.isArray(detail.campaign_activities))
          throw new AppError(
            "Constant Contact returned incomplete campaign activities.",
            502,
          );
        for (const item of detail.campaign_activities) {
          if (item.role === "permalink") continue;
          if (typeof item.campaign_activity_id !== "string")
            throw new AppError(
              "Constant Contact returned an activity without an ID.",
              502,
            );
          const activityId = item.campaign_activity_id;
          const activityPath = `/v3/emails/activities/${encodeURIComponent(activityId)}`;
          const sends = completedSends(
            await call(activityPath + "/send_history"),
          );
          if (!sends.length) continue;
          const dates = sends.map((send) => new Date(send.run_date));
          if (dates.some((date) => Number.isNaN(date.getTime())))
            throw new AppError(
              "Constant Contact returned a send without a valid date.",
              502,
            );
          const [activity, preview] = await Promise.all([
            call(activityPath + "?include=html_content,permalink_url"),
            call(activityPath + "/previews"),
          ]);
          const sourceHtml =
            typeof activity.html_content === "string"
              ? activity.html_content
              : null;
          const previewHtml =
            typeof preview.preview_html_content === "string"
              ? preview.preview_html_content
              : null;
          if (
            Math.max(sourceHtml?.length || 0, previewHtml?.length || 0) >
            2000000
          )
            throw new AppError(
              "An archived email exceeds the 2 MB import limit.",
              422,
            );
          const sourceHash = sourceHtml
            ? createHash("sha256").update(sourceHtml).digest("hex")
            : null;
          const existing = await db.archivedEmail.findUnique({
            where: {
              accountId_activityId: {
                accountId: current.accountId,
                activityId,
              },
            },
            select: {
              id: true,
              sourceHash: true,
              sourceHtml: true,
              createdAt: true,
            },
          });
          if (shouldSkipArchivedEmail(existing, sourceHash)) {
            if (
              existing &&
              changedAt &&
              changedAt.getTime() > existing.createdAt.getTime()
            ) {
              await db.archivedEmail.update({
                where: { id: existing.id },
                data: { createdAt: syncedAt },
              });
              persistedOnPage++;
            }
            continue;
          }
          const data = {
            accountId: current.accountId,
            campaignId: campaign.campaign_id,
            activityId,
            role: item.role || "email",
            campaignType: campaign.type || "UNKNOWN",
            campaignName: campaign.name || "Untitled campaign",
            subject: String(activity.subject || preview.subject || ""),
            preheader: activity.preheader || preview.preheader || null,
            fromName: activity.from_name || null,
            fromEmail: activity.from_email || null,
            sentAt: new Date(Math.min(...dates.map((date) => date.getTime()))),
            sendCount: sends.reduce(
              (count, send) => count + (Number(send.count) || 0),
              0,
            ),
            sourceHtml,
            previewHtml,
            previewText:
              typeof preview.preview_text_content === "string"
                ? preview.preview_text_content
                : null,
            permalink: activity.permalink_url || null,
            sourceHash,
            warning:
              !sourceHtml || !previewHtml
                ? "Source or preview HTML is missing."
                : null,
            createdAt: syncedAt,
          };
          if (existing) {
            await db.archivedEmail.update({ where: { id: existing.id }, data });
            updatedEmails.push({
              id: existing.id,
              sentAt: data.sentAt,
              sourceHtml,
              previewHtml,
            });
          } else {
            await db.archivedEmail.create({ data });
            createdAny = true;
          }
          persistedOnPage++;
        }
      }
      if (!finishedPage) break;
      cursor = next;
      scannedDelta += page.campaigns.length;
      if (!next) {
        completed = true;
        break;
      }
    }
    const stored = await db.archivedEmail.count({
      where: { accountId: current.accountId },
    });
    const missing = await db.archivedEmail.count({
      where: {
        accountId: current.accountId,
        OR: [{ sourceHtml: null }, { previewHtml: null }],
      },
    });
    const updated = await db.archiveImport.updateMany({
      where: { id: current.id, leaseUntil: lease },
      data: {
        cursor,
        ...(scannedDelta ? { scanned: { increment: scannedDelta } } : {}),
        stored,
        missing,
        status: completed ? "completed" : "running",
        finishedAt: completed ? new Date() : null,
        leaseUntil: null,
      },
    });
    if (!updated.count)
      throw new AppError("Archive import lease expired; retry the page.", 409);
    // Inventory images only for newly imported or updated emails.
    await syncArchiveImages();
    return db.archiveImport.findUnique({ where: { id: current.id } });
  } catch (error) {
    await syncArchiveImages();
    const retry = retryableArchiveError(error);
    await db.archiveImport.updateMany({
      where: { id: current.id, leaseUntil: lease },
      data: {
        cursor,
        ...(scannedDelta ? { scanned: { increment: scannedDelta } } : {}),
        status: retry ? "pending" : "paused",
        error: retry
          ? null
          : error instanceof Error
            ? error.message.slice(0, 500)
            : "Archive import failed.",
        leaseUntil: null,
      },
    });
    if (retry)
      return db.archiveImport.findUnique({ where: { id: current.id } });
    throw error;
  }
}

export async function archivePreview(id: string) {
  const item = await db.archivedEmail.findFirst({
    where: { id },
    select: { accountId: true, previewHtml: true, sourceHtml: true },
  });
  if (!item) throw new AppError("Archived email not found.", 404);
  const html =
    item.previewHtml ||
    item.sourceHtml ||
    "<p>No HTML was available for this email.</p>";
  const found = rewriteArchiveImages(html).urls;
  const images = found.size
    ? await db.archivedImage.findMany({
        where: {
          accountId: item.accountId,
          url: { in: [...found] },
          status: "copied",
        },
        select: { url: true, storagePath: true },
      })
    : [];
  const mapped = new Map(
    images
      .filter((image) => image.storagePath)
      .map((image) => [image.url, archiveImageUrl(image.storagePath!)]),
  );
  return {
    html: rewriteArchiveImages(html, mapped, true).html,
    unresolved: found.size - mapped.size,
  };
}

export async function createCampaignFromArchive(id: string, userId: string) {
  const [item, importJob, footer] = await Promise.all([
    db.archivedEmail.findUnique({ where: { id } }),
    db.archiveImport.findUnique({ where: { id: "constant-contact" } }),
    getDefaultFooter(),
  ]);
  if (!item || item.accountId !== importJob?.accountId)
    throw new AppError("Archived email not found.", 404);
  const html = item.sourceHtml || item.previewHtml;
  if (!html)
    throw new AppError("This archived email has no HTML to convert.", 409);
  const found = rewriteArchiveImages(html).urls;
  const images = found.size
    ? await db.archivedImage.findMany({
        where: {
          accountId: item.accountId,
          url: { in: [...found] },
          status: "copied",
        },
        select: { url: true, storagePath: true },
      })
    : [];
  const mapped = new Map(
    images
      .filter((image) => image.storagePath)
      .map((image) => [image.url, archiveImageUrl(image.storagePath!)]),
  );
  const prepared = prepareArchiveForConversion(html, mapped);
  const subjectConverted = convertConstantContactMergeTags(item.subject);
  const preheaderConverted = convertConstantContactMergeTags(
    item.preheader || "",
  );
  const { content, report } = convertHtmlTemplate(prepared.html);
  combineImportedParagraphs(content);
  normalizeImportedTitleColors(content, true);
  if (!content.blocks.length)
    throw new AppError(
      "This email has no content Templatical can convert.",
      409,
    );
  if (prepared.removedImages || found.size > mapped.size)
    report.warnings.push(
      "Images without a workspace backup, including backgrounds, were omitted. Replace any needed images before sending.",
    );
  const mergeTagNotes = [
    ...new Set([
      ...prepared.mergeTagNotes,
      ...subjectConverted.notes,
      ...preheaderConverted.notes,
    ]),
  ];
  for (const note of mergeTagNotes) report.warnings.push(note);
  const unconvertedMergeTags = [
    ...new Set([
      ...prepared.unconvertedMergeTags,
      ...subjectConverted.unconverted,
      ...preheaderConverted.unconverted,
    ]),
  ];
  if (unconvertedMergeTags.length)
    report.warnings.push(
      `Unconverted Constant Contact merge tags remain and must be replaced before sending: ${unconvertedMergeTags.join(", ")}.`,
    );
  report.warnings.push(
    "Review and replace old Constant Contact tracking, unsubscribe, and footer content before sending.",
  );
  report.entries = report.entries.filter(
    (entry) => entry.status !== "converted",
  );
  content.settings.preheaderText =
    preheaderConverted.text || content.settings.preheaderText;
  if (JSON.stringify(content).length > 2_000_000)
    throw new AppError(
      "The converted email exceeds the editor size limit.",
      413,
    );
  return db.campaign.create({
    data: {
      name: item.campaignName.slice(0, 120),
      content: content as unknown as Prisma.InputJsonValue,
      subject: subjectConverted.text,
      preheader: preheaderConverted.text,
      fromName: item.fromName || "",
      sourceArchiveId: item.id,
      conversionReport: report as unknown as Prisma.InputJsonValue,
      footerId: footer.id,
      createdBy: userId,
      revisions: {
        create: {
          content: content as unknown as Prisma.InputJsonValue,
          label: "Imported",
          createdBy: userId,
          automatic: false,
        },
      },
    },
    select: { id: true },
  });
}
