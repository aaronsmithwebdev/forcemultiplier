import { session } from "@/lib/auth";
import { ResetPasswordForm } from "@/components/auth-forms";

export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  let user = null;
  try {
    user = await session();
  } catch {
    user = null;
  }
  const params = await searchParams;
  const mode = params.mode === "invite" ? "invite" : "recovery";
  return (
    <ResetPasswordForm
      email={user?.email ?? ""}
      initialName={user?.name ?? ""}
      mode={mode}
      hasSession={!!user}
    />
  );
}
