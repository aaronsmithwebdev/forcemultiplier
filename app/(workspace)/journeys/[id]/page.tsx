import { JourneyBuilder } from "@/components/journeys/journey-builder";
import { requireSession } from "@/lib/auth";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, user] = await Promise.all([params, requireSession()]);
  return <JourneyBuilder id={id} userEmail={user.email || ""} />;
}
