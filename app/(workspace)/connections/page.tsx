import { session } from "@/lib/auth";
import { Empty, Heading } from "@/components/common";
import { Connections } from "@/components/connections";

export default async function Page() {
  const user = await session();
  if (user?.role !== "admin") {
    return (
      <>
        <Heading title="Connections" />
        <Empty
          title="Admin access required"
          description="Only workspace admins can manage Salesforce, Constant Contact, Mailgun, Funraisin, and AI provider connections."
        />
      </>
    );
  }
  return <Connections />;
}
