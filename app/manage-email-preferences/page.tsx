import type { Metadata } from "next";
import { SubscriberPreferences } from "@/components/subscriber-preferences";

export const metadata: Metadata = {
  title: "Manage email preferences",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  return <SubscriberPreferences token={token ?? ""} />;
}
