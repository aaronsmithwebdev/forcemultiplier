import { JourneyEmailEditor } from "@/components/journeys/journey-email-editor";
import { requireSession } from "@/lib/auth";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; emailId: string }>;
}) {
  const [{ id, emailId }, user] = await Promise.all([params, requireSession()]);
  return (
    <JourneyEmailEditor
      journeyId={id}
      emailId={emailId}
      userEmail={user.email || ""}
    />
  );
}
