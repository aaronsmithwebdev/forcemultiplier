import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { CampaignRecipients } from "@/components/campaign-recipients";
import { CampaignSteps } from "@/components/campaign-steps";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <div className="campaign-audience-page">
      <Link href="/campaigns" className="back-link">
        <ArrowLeft size={15} /> Campaigns
      </Link>
      <CampaignSteps id={id} current="audience" />
      <div className="campaign-audience-heading">
        <div>
          <h1>Select audience</h1>
          <p>
            Choose who receives this email, then review the final count and
            send.
          </p>
        </div>
        <Link href={`/campaigns/${id}/settings`} className="button secondary">
          <ArrowLeft size={16} /> Send settings
        </Link>
      </div>
      <CampaignRecipients id={id} />
    </div>
  );
}
