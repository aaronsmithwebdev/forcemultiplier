import { Prisma } from "@prisma/client";
import { createDefaultTemplateContent } from "@templatical/types";
import type { TemplateContent } from "@templatical/types";
import { db } from "./db";
import { getDefaultFooter } from "./email-footers";
import { AppError } from "./errors";
import { normalizeImportedTitleColors } from "./archive-conversion";
import { renderCampaignHtml } from "./campaign-email";
import { campaignListMetrics } from "./campaign-results";

export type CampaignPatch = Partial<{
  name: string;
  content: TemplateContent;
  subject: string;
  preheader: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  serviceNotice: boolean;
  footerId: string | null;
}>;

const campaignSelect = {
  id: true,
  name: true,
  content: true,
  sourceArchiveId: true,
  conversionReport: true,
  sourceArchive: {
    select: { campaignName: true },
  },
  status: true,
  subject: true,
  preheader: true,
  fromName: true,
  fromEmail: true,
  replyToEmail: true,
  serviceNotice: true,
  footerId: true,
  footer: {
    select: { id: true, name: true, content: true, isDefault: true },
  },
  createdAt: true,
  updatedAt: true,
} as const;

export async function listCampaigns(search = "") {
  const rows = await db.campaign.findMany({
    where: search
      ? { name: { contains: search.slice(0, 100), mode: "insensitive" } }
      : undefined,
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      name: true,
      status: true,
      subject: true,
      createdAt: true,
      updatedAt: true,
      send: {
        select: {
          id: true,
          status: true,
          createdAt: true,
          scheduledAt: true,
          finishedAt: true,
          _count: { select: { recipients: true } },
        },
      },
    },
  });
  const sentIds = rows
    .filter((row) => row.send?.status === "sent")
    .map((row) => row.send!.id);
  const metricsBySend = await campaignListMetrics(sentIds);
  return rows.map((row) => ({
    ...row,
    send: row.send
      ? {
          ...row.send,
          metrics: metricsBySend.get(row.send.id) ?? null,
        }
      : null,
  }));
}

export async function getCampaign(id: string) {
  const campaign = await db.campaign.findUnique({
    where: { id },
    select: campaignSelect,
  });
  if (!campaign) throw new AppError("Campaign not found.", 404);
  if (campaign.sourceArchiveId)
    normalizeImportedTitleColors(
      campaign.content as unknown as TemplateContent,
    );
  return campaign;
}

export async function campaignThumbnailHtml(id: string) {
  const campaign = await getCampaign(id);
  return renderCampaignHtml(
    campaign.content as unknown as TemplateContent,
    (campaign.footer?.content ?? null) as unknown as TemplateContent | null,
  );
}

export async function createCampaign(
  name: string,
  userId: string,
  templateId?: string,
) {
  const [template, footer] = await Promise.all([
    templateId
      ? db.emailTemplate.findUnique({
          where: { id: templateId },
          select: { content: true },
        })
      : null,
    getDefaultFooter(),
  ]);
  if (templateId && !template)
    throw new AppError("Email template not found.", 404);
  const content = (template?.content ||
    createDefaultTemplateContent()) as Prisma.InputJsonValue;
  const preheader = String(
    (content as unknown as TemplateContent).settings?.preheaderText || "",
  );
  return db.campaign.create({
    data: { name, content, preheader, footerId: footer.id, createdBy: userId },
    select: campaignSelect,
  });
}

export async function saveCampaign(id: string, patch: CampaignPatch) {
  const current = await getCampaign(id);
  if (patch.footerId != null) {
    const footer = await db.emailFooter.findUnique({
      where: { id: patch.footerId },
      select: { id: true },
    });
    if (!footer) throw new AppError("Email footer not found.", 404);
  }
  let content = (patch.content ||
    current.content) as unknown as TemplateContent;
  if (current.sourceArchiveId) normalizeImportedTitleColors(content);
  if (patch.preheader !== undefined) {
    const settings = {
      ...content.settings,
      ...(patch.preheader
        ? { preheaderText: patch.preheader }
        : { preheaderText: undefined }),
    };
    content = JSON.parse(JSON.stringify({ ...content, settings }));
  }
  const preheader =
    patch.preheader ?? String(content.settings?.preheaderText || "");
  return db.campaign.update({
    where: { id },
    data: {
      ...patch,
      preheader,
      content: content as unknown as Prisma.InputJsonValue,
    },
    select: campaignSelect,
  });
}

export async function deleteCampaign(id: string) {
  const sent = await db.campaignSend.findUnique({
    where: { campaignId: id },
    select: { id: true },
  });
  if (sent)
    throw new AppError("A campaign with a send record cannot be deleted.", 409);
  const deleted = await db.campaign.deleteMany({ where: { id } });
  if (!deleted.count) throw new AppError("Campaign not found.", 404);
  return { ok: true };
}
