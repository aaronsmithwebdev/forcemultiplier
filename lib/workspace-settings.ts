import { db } from "./db";

const SETTINGS_ID = "workspace";

async function settings() {
  return db.workspaceSettings.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID },
    update: {},
  });
}

export async function workspaceSettingsState() {
  const row = await settings();
  return {
    businessName: row.businessName,
    logoUrl: row.logoUrl,
    timeZone: row.timeZone,
    audienceFreshnessDays: row.audienceFreshnessDays,
    schedulerReady: Boolean(process.env.CRON_SECRET),
  };
}

export async function saveWorkspaceSettings(
  timeZone: string,
  audienceFreshnessDays: number,
  businessName?: string | null,
  logoUrl?: string | null,
) {
  await settings();
  await db.workspaceSettings.update({
    where: { id: SETTINGS_ID },
    data: {
      timeZone,
      audienceFreshnessDays,
      businessName,
      logoUrl,
    },
  });
  return workspaceSettingsState();
}
