import { db } from "@/lib/db";
import type { Metadata } from "next";
import { SubscriberPreferences } from "@/components/subscriber-preferences";

export const metadata: Metadata = {
  title: { absolute: "Manage email preferences" },
  description: "Choose which marketing emails you receive.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const branding = await db.workspaceSettings.findUnique({
    where: { id: "workspace" },
    select: { businessName: true, logoUrl: true },
  });
  return (
    <SubscriberPreferences
      token={token ?? ""}
      businessName={branding?.businessName}
      logoUrl={branding?.logoUrl}
    />
  );
}
