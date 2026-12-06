import { CampaignResults } from "@/components/campaign-results";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <CampaignResults id={id} />;
}
