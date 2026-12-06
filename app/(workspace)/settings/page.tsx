import { session } from "@/lib/auth";
import { Empty, Heading } from "@/components/common";
import { WorkspaceSettings } from "@/components/workspace-settings";

export default async function Page() {
  const user = await session();
  if (user?.role !== "admin") {
    return (
      <>
        <Heading title="Settings" />
        <Empty
          title="Admin access required"
          description="Only workspace admins can update branding, time zone, freshness, and retention settings."
        />
      </>
    );
  }
  return <WorkspaceSettings />;
}
