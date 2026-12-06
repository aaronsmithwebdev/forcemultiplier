import { session } from "@/lib/auth";
import { Empty, Heading } from "@/components/common";
import { UserManagement } from "@/components/user-management";

export default async function Page() {
  const user = await session();
  if (user?.role !== "admin") {
    return (
      <>
        <Heading title="Users" />
        <Empty
          title="Admin access required"
          description="Only workspace admins can invite users, change roles, or revoke access."
        />
      </>
    );
  }
  return <UserManagement />;
}
